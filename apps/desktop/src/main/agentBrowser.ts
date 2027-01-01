import { BrowserWindow, session as electronSession } from 'electron';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import type { AgentPage as Page } from './agentPage.js';
import { validateBrowserInput } from '@nekko-agent/shared';
import type { WebTaskControl, WebTaskState } from '@nekko-agent/shared';
import { captureWindow } from './windowCapture.js';
import { quietLoadFailures } from './quietLoadFailures.js';
import { nativeDriver } from './agentNativeDriver.js';
import { isAllowedNavigation } from './agentCdpTransport.js';
import { describeLogs, runPageAction, watchPage, type PageLogEntry } from './agentBrowserActions.js';
import { findStop, hostInSites, hostOf, navigationStop, refsFromSnapshot, stringList, type Stop } from './agentBrowserStops.js';
import { sitesOfCookies } from '../webTaskBrowser.js';
import { phaseRecorder, untimed, type BrowserTiming, type PhaseMark } from './agentBrowserTiming.js';

export type { BrowserTiming } from './agentBrowserTiming.js';

/** A hidden browser nobody has touched for this long is closed. Each one is a
 *  full renderer with its own compositor and GPU surfaces even while asleep,
 *  and agents rarely send `close`, so they used to pile up until the app quit. */
const IDLE_CLOSE_MS = 3 * 60_000;
const REAP_EVERY_MS = 30_000;
/** A tab no action has needed for this long stops rendering (see `tabRenderer`). */
const SLEEP_AFTER_MS = 15_000;
const MAX_TABS = 8;
/**
 * The one browser profile that keeps sign-ins (spec/agents/web-tasks.md). A
 * chat uses it only while it has an approved web task; every other chat keeps
 * its own in-memory profile. Stored on this computer, never synced.
 */
export const KEPT_PARTITION = 'persist:nekko-web-tasks';
/** How long one `signInWait` request waits before answering "not yet". */
const SIGN_IN_POLL_MS = 20_000;
/** How long one `downloadSave` request waits before answering "not yet". */
const DOWNLOAD_POLL_MS = 20_000;
/** How long a click waits to see whether it started a download. */
const DOWNLOAD_SETTLE_MS = 250;
/** Most downloads one chat may hold waiting for an answer; more are refused. */
const MAX_HELD_DOWNLOADS = 3;
/** A held download larger than this is cancelled. */
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;
/** Screenshot pixels above this size are not attached to the model. */
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

/** One chat's owned native pages; tests may substitute a fake. */
export interface BrowserDriver {
  /** Adopt a fresh about:blank owned window. `mark` times its startup phases. */
  adopt(win: BrowserWindow, mark?: PhaseMark): Promise<Page>;
  /** Release a window after reaper, crash or tab close. */
  forget(win: BrowserWindow): void;
  close(): Promise<void>;
}
export type BrowserDriverFactory = () => Promise<BrowserDriver>;

/** The dialogs the daemon may ask main to draw (`{ tool: 'dialog', kind }`). */
export const SHELL_DIALOGS = new Set(['openFiles', 'pickFolder', 'saveFile', 'message']);
export type ShellDialog = 'openFiles' | 'pickFolder' | 'saveFile' | 'message';

/** What the window shell answers for the engine daemon (see `shellBridge` in ipc.ts). */
export interface ShellBridge {
  /** The app window's native handle as a decimal string (HWND, X11 id, NSView pointer), or null. */
  nativeWindow(): string | null;
  dialog(kind: ShellDialog, options: Record<string, unknown>): Promise<unknown>;
  quitForUpdate(): void;
  /** The app's normal quit: `app:quit` from a phone the owner allowed to (SK-3, `quitFromPhone`). */
  quit?(): void;
  /** Versioned supervisor discovery; absent on older shells. */
  serviceStatus?(): { protocolVersion: 1; agentRunning: boolean; restart: boolean; updateInstall: boolean };
  /** Accept a delayed restart owned by Electron, never by the daemon itself. */
  serviceRestart?(): { restarting: true };
  /** Reserve the same action lock before the daemon launches an installer. */
  servicePrepareInstall?(): { prepared: true };
}


/** What a browser request answers: the text for the model, a screenshot, or a stop the engine must ask about first. */
/** A file a page of a web task started downloading, held until the person answers. */
export interface DownloadNotice { id: string; name: string; host: string; bytes: number }
export interface BrowserReply { output: string; image?: { data: string; mime: 'image/png'; width: number; height: number }; stop?: Stop; downloads?: DownloadNotice[] }

/**
 * A download in a web task is not refused and not saved: it lands in a private
 * holding folder under a random name, where nothing opens it. The engine asks
 * the person, and only a yes moves it to the chat's folder; a no deletes it.
 */
interface HeldDownload extends DownloadNotice { hold: string; item: Electron.DownloadItem; state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'; reported: boolean; waiters: Array<() => void> }

/** A page-given file name as a plain name: no folders, no leading dot, nothing a file system refuses. */
export function plainFileName(raw: string): string {
  const base = (raw.split(/[/\\]/).pop() ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim().replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 120);
  return base || 'download';
}

/** `dir/name`, or `dir/name (2).ext` and so on when that is taken: a download never replaces a file. */
export async function freePath(dir: string, name: string): Promise<string> {
  const ext = extname(name), stem = basename(name, ext);
  for (let n = 1; n < 1000; n++) {
    const candidate = join(dir, n === 1 ? name : `${stem} (${n})${ext}`);
    try { await stat(candidate); } catch { return candidate; }
  }
  throw new Error('Too many files with that name.');
}

interface Tab { win: BrowserWindow; page: Page; log: PageLogEntry[]; renderer: TabRenderer; /** What each ref of the last snapshot is (agentBrowserStops). */ refs: Map<string, { role: string; label: string }> }

/** Actions that wait on the page's next frame: a click's input ack, a screenshot's paint. */
const FRAME_ACTIONS = new Set(['click', 'screenshot']);

export interface TabRenderer {
  /** Run `work` with the tab rendering; it goes back to sleep `sleepAfterMs` after the last hold ends. */
  hold<T>(work: () => Promise<T>): Promise<T>;
  dispose(): void;
}

/**
 * Keep a hidden tab's renderer asleep between actions.
 *
 * The windows used to be created with backgroundThrottling off and the default
 * paintWhenInitiallyHidden, so content treated every never-shown window as
 * visible: each one kept its layers rasterized in the GPU process and drew
 * about a frame a second for as long as the tab lived. Now a window starts
 * hidden (`paintWhenInitiallyHidden: false`) with throttling allowed, so its
 * render widget is really hidden: no frames, timers throttled, and nothing
 * rasterized until an action needs it.
 *
 * `setBackgroundThrottling(false)` shows a hidden widget again as
 * hidden-but-painting (Electron 45, `WebContents::SetBackgroundThrottling`),
 * and `true` hides it again. A cross-site navigation replaces the widget with
 * one created hidden, and a fresh out-of-process iframe's view is only shown
 * together with its main widget, so a wake hides first and then shows, and
 * runs again whenever a frame commits while the tab is awake: whatever widgets
 * the page has by then all paint. Only the first of overlapping holds wakes, so
 * a capture never hides a tab mid-action.
 *
 * `stopPainting()`, `startPainting()` and `setFrameRate()` are not used: in
 * Electron they only act on offscreen-rendering windows and are no-ops here.
 */
export function tabRenderer(win: BrowserWindow, sleepAfterMs = SLEEP_AFTER_MS): TabRenderer {
  let holds = 0;
  let asleep = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => { if (timer) clearTimeout(timer); timer = undefined; };
  const wake = () => {
    if (win.isDestroyed()) return;
    win.webContents.setBackgroundThrottling(true);
    win.webContents.setBackgroundThrottling(false);
    asleep = false;
  };
  const onCommit = () => { if (!asleep) wake(); };
  win.webContents.on('did-frame-navigate', onCommit);
  const sleep = () => {
    timer = undefined;
    if (holds || asleep || win.isDestroyed()) return;
    win.webContents.setBackgroundThrottling(true);
    asleep = true;
  };
  const rest = () => {
    cancel();
    if (holds || asleep || win.isDestroyed()) return;
    timer = setTimeout(sleep, sleepAfterMs);
    timer.unref?.();
  };
  return {
    async hold<T>(work: () => Promise<T>): Promise<T> {
      cancel();
      holds++;
      try {
        if (holds === 1) wake();
        return await work();
      } finally { holds--; rest(); }
    },
    dispose() { cancel(); if (!win.isDestroyed()) win.webContents.off('did-frame-navigate', onCommit); },
  };
}

/** Two animation frames: the page has painted what it has. Bounded, so a page that never paints fails the capture rather than the request. */
function nextFrames(win: BrowserWindow, timeoutMs = 5_000): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))').catch(() => {}),
    new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Run `work` with the hidden window's compositor kept awake. Once a hidden
 * window has gone idle it produces about one frame a second, so a click (whose
 * input event is acknowledged on the next frame) took about 1 s and a
 * screenshot (two animation frames, then the capture) about 2 s. A frame
 * subscription for just the action keeps frames coming; the window stays
 * hidden, and nothing is subscribed between actions.
 */
export async function withFramesAwake<T>(win: BrowserWindow, work: () => Promise<T>): Promise<T> {
  if (win.isDestroyed() || win.isVisible()) return work();
  win.webContents.beginFrameSubscription(false, () => {});
  try { return await work(); }
  finally { if (!win.isDestroyed()) win.webContents.endFrameSubscription(); }
}

/** First line of anything thrown. A page-side rejection (a DOMException from
 *  getDisplayMedia, say) crosses executeJavaScript as a plain object with no
 *  message, and reading `.message.split` on it crashed the request handler. */
export function errorLine(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : (error as { message?: unknown } | null)?.message;
  return (typeof message === 'string' && message.trim() ? message : 'Browser request failed.').split('\n')[0];
}

/** A tab the person has in front of them to sign in. Nothing reads or drives it until they close the window. */
interface HandOver { tab: Tab; /** A sign-in the agent asked for, or the person taking the window from the chat. */ kind: 'signIn' | 'takeOver'; done: boolean; finish: () => void; waiters: Array<() => void> }
interface ChatBrowser { tabs: Tab[]; active: number; driver: BrowserDriver; lastUsed: number; queue: Promise<unknown>; /** Uses the profile that keeps sign-ins. */ kept: boolean; handOver?: HandOver; /** The person paused the task from the chat. */ paused?: boolean; /** The person took the window and gave it back; the next step says so once. */ returned?: boolean; downloads: HeldDownload[] }

const PERSON_HAS_IT = 'The person has the browser window to sign in. Nothing can be done in it until they close the window.';
const PERSON_TOOK_IT = 'The person took over the browser window. Nothing can be done in it until they hand it back. Do not try another way: tell them you are waiting and end your turn.';
const PERSON_PAUSED = 'The person paused this web task. Nothing was done. Do not try another way: tell them you are waiting and end your turn.';
const PERSON_RETURNED = 'The person took over the browser and has handed it back: the page may have changed. Take a snapshot before acting.';
const heldBy = (state: HandOver) => state.kind === 'takeOver' ? PERSON_TOOK_IT : PERSON_HAS_IT;



/** Private tool bridge. Only the backend receives its capability token, never page content. */
export async function startAgentBrowser(options: {
  driver?: BrowserDriverFactory;
  /** An older daemon's `workspace:add` asks for the native folder picker here (`{ tool: 'pickFolder' }`). */
  pickFolder?: () => Promise<string | null>;
  /**
   * What the engine daemon asks of the window shell now that it answers the
   * native channels itself (crates/nekkod/src/native.rs): the app window's
   * native handle to own its dialogs (`nativeWindow`), a dialog drawn here
   * where the daemon cannot draw one (`dialog`: macOS), and quitting so a
   * downloaded update can install (`quitForUpdate`).
   */
  shell?: ShellBridge;
  /** Phase timings for each chat request (diagnostics; never sent to the model). */
  onTiming?: (timing: BrowserTiming) => void;
  /** Keep hidden windows producing frames during clicks and screenshots (default true; benchmarks compare without). */
  wakeFrames?: boolean;
  /** How long a tab keeps rendering after its last action (default 15 s; tests shorten it). */
  sleepAfterMs?: number;
  /** How long one sign-in wait request blocks (default 20 s; tests shorten it). */
  signInPollMs?: number;
  /** How long one download wait request blocks (default 20 s), and how long a click waits for a download to start (default 250 ms). */
  downloadPollMs?: number;
  downloadSettleMs?: number;
  /** Called once per chat's partition: Settings > Connections' request guard. */
  guard?: (session: Electron.Session) => void;
} = {}): Promise<{ url: string; token: string; close: () => void; /** The sites the browser that keeps sign-ins holds something for. */ signedInSites: () => Promise<string[]>; /** Forget one site's sign-in there, or every site's. */ signOut: (site?: string) => Promise<void>; taskState: (sessionId: string) => WebTaskState; taskControl: (sessionId: string, op: WebTaskControl) => WebTaskState }> {
  const createDriver = options.driver ?? nativeDriver;
  const token = randomBytes(32).toString('hex');
  const chats = new Map<string, ChatBrowser>();
  const starting = new Map<string, Promise<ChatBrowser>>();
  // Electron never frees a partition's session, so a fresh random partition
  // per window grew without bound. One in-memory partition per chat (salted
  // per launch) keeps chats isolated and is reused when a window reopens.
  const partitionSalt = randomBytes(16).toString('hex');
  const guardedPartitions = new Set<string>();
  const partitionFor = (sessionId: string, kept: boolean) => kept ? KEPT_PARTITION : `nekko-browser-${createHash('sha256').update(partitionSalt + sessionId).digest('hex').slice(0, 32)}`;

  const activeTab = (chat: ChatBrowser | undefined): Tab | undefined => chat?.tabs[chat.active];

  // Made on the first download, readable by this user only, removed when the bridge closes.
  let holdDir: string | undefined;
  const dropDownload = (chat: ChatBrowser, held: HeldDownload) => {
    const index = chat.downloads.indexOf(held);
    if (index >= 0) chat.downloads.splice(index, 1);
    if (held.state === 'progressing') { try { held.item.cancel(); } catch { /* already gone */ } }
    for (const wake of held.waiters.splice(0)) wake();
    void rm(held.hold, { force: true }).catch(() => {});
  };

  /** A download in the kept browser: held for the chat whose page started it, refused when no task owns the page. */
  const onKeptDownload = (event: { preventDefault(): void }, item: Electron.DownloadItem, contents: Electron.WebContents) => {
    const chat = [...chats.values()].find((c) => c.kept && c.tabs.some((t) => !t.win.isDestroyed() && t.win.webContents === contents));
    const tab = chat?.tabs.find((t) => t.win.webContents === contents);
    if (!chat || !tab || chat.downloads.length >= MAX_HELD_DOWNLOADS || item.getTotalBytes() > MAX_DOWNLOAD_BYTES) { event.preventDefault(); return; }
    const id = randomBytes(12).toString('hex');
    // Electron needs the path now, before this handler returns.
    holdDir ??= mkdtempSync(join(tmpdir(), 'nekko-held-'));
    const hold = join(holdDir, id);
    item.setSavePath(hold);
    // The site the person sees is the page's; the file itself often comes from a storage host.
    const held: HeldDownload = { id, name: plainFileName(item.getFilename()), host: hostOf(tab.page.url()) || hostOf(item.getURL()), bytes: Math.max(0, item.getTotalBytes()), hold, item, state: 'progressing', reported: false, waiters: [] };
    chat.downloads.push(held);
    item.on('updated', () => { if (item.getReceivedBytes() > MAX_DOWNLOAD_BYTES) item.cancel(); });
    item.once('done', (_event, state) => {
      held.state = state;
      if (state === 'completed') held.bytes = item.getReceivedBytes() || held.bytes;
      for (const wake of held.waiters.splice(0)) wake();
    });
  };

  /** The downloads the engine has not been told about yet. A click waits a moment for one to start. */
  const newDownloads = async (chat: ChatBrowser, wait: boolean): Promise<DownloadNotice[] | undefined> => {
    if (!chat.kept) return undefined;
    const settle = options.downloadSettleMs ?? DOWNLOAD_SETTLE_MS;
    if (wait && settle > 0 && !chat.downloads.some((d) => !d.reported)) await new Promise((resolve) => setTimeout(resolve, settle));
    const fresh = chat.downloads.filter((d) => !d.reported);
    if (!fresh.length) return undefined;
    for (const d of fresh) d.reported = true;
    return fresh.map(({ id, name, host, bytes }) => ({ id, name, host, bytes }));
  };

  const closeChat = (sessionId: string) => {
    const chat = chats.get(sessionId);
    if (!chat) return;
    chats.delete(sessionId);
    chat.handOver?.finish();
    for (const held of [...chat.downloads]) dropDownload(chat, held);
    // Detach before destroying: destroying a window whose debugger is still
    // attached stalls Electron's main thread.
    for (const tab of chat.tabs) chat.driver.forget(tab.win);
    void chat.driver.close().catch(() => {});
    for (const tab of chat.tabs) if (!tab.win.isDestroyed()) tab.win.destroy();
  };

  const reaper = setInterval(() => {
    const now = Date.now();
    for (const [sessionId, chat] of chats) {
      if (chat.tabs.some((t) => !t.win.isDestroyed() && t.win.isVisible()) || now - chat.lastUsed < IDLE_CLOSE_MS) continue;
      closeChat(sessionId);
    }
  }, REAP_EVERY_MS);
  reaper.unref();

  const makeWindow = (sessionId: string, kept: boolean): BrowserWindow => {
    const win = new BrowserWindow({
      width: 1100, height: 760, title: 'Nekko Browser',
      show: false, skipTaskbar: true,
      // Starts really hidden and asleep; `tabRenderer` wakes it for each action.
      paintWhenInitiallyHidden: false,
      // On Linux, focusable=false changes window-manager stacking behavior.
      ...(process.platform !== 'linux' ? { focusable: false } : {}),
      webPreferences: { partition: partitionFor(sessionId, kept), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: true, disableDialogs: true },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // The agent already gets a failed navigation back; keep Electron's
    // duplicate warning off the app's console.
    quietLoadFailures(win.webContents);
    win.webContents.on('will-navigate', (event, target) => { if (!/^https?:\/\//i.test(target)) event.preventDefault(); });
    win.webContents.on('will-redirect', (event, target) => { if (!/^https?:\/\//i.test(target)) event.preventDefault(); });
    win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    win.webContents.session.setPermissionCheckHandler(() => false);
    // The partition outlives a reaped window; listen once, not per reopen.
    const partition = partitionFor(sessionId, kept);
    if (!guardedPartitions.has(partition)) { guardedPartitions.add(partition); win.webContents.session.on('will-download', kept ? onKeptDownload : (event) => event.preventDefault()); options.guard?.(win.webContents.session); }
    return win;
  };

  const openTab = async (sessionId: string, chat: ChatBrowser, mark: PhaseMark = untimed): Promise<Tab> => {
    if (chat.tabs.length >= MAX_TABS) throw new Error(`At most ${MAX_TABS} tabs per chat; close one first.`);
    const win = makeWindow(sessionId, chat.kept);
    const renderer = tabRenderer(win, options.sleepAfterMs);
    try {
      // Awake while the driver attaches, as an action would be.
      const page = await renderer.hold(async () => {
        await mark('window', () => win.loadURL('about:blank'));
        return chat.driver.adopt(win, mark);
      });
      const tab: Tab = { win, page, log: [], renderer, refs: new Map() };
      watchPage(page, tab.log);
      win.on('closed', () => {
        tab.renderer.dispose();
        chat.driver.forget(win);
        const index = chat.tabs.indexOf(tab);
        if (index < 0) return;
        chat.tabs.splice(index, 1);
        if (chat.active >= chat.tabs.length) chat.active = Math.max(0, chat.tabs.length - 1);
        if (!chat.tabs.length && chats.get(sessionId) === chat) closeChat(sessionId);
      });
      chat.tabs.push(tab);
      chat.active = chat.tabs.length - 1;
      return tab;
    } catch (error) {
      renderer.dispose();
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
  };

  const ensureChat = async (sessionId: string, mark: PhaseMark = untimed, kept = false): Promise<ChatBrowser> => {
    const existing = chats.get(sessionId);
    if (existing && existing.kept === kept) return existing;
    // A task starting or ending moves the chat between profiles: its old
    // windows belong to the other one.
    if (existing) closeChat(sessionId);
    let start = starting.get(sessionId);
    if (!start) {
      start = (async () => {
        const chat: ChatBrowser = { tabs: [], active: 0, driver: await mark('driver', createDriver), lastUsed: Date.now(), queue: Promise.resolve(), kept, downloads: [] };
        chats.set(sessionId, chat);
        try { await openTab(sessionId, chat, mark); }
        catch (error) { closeChat(sessionId); throw error; }
        return chat;
      })().finally(() => starting.delete(sessionId));
      starting.set(sessionId, start);
    }
    return start;
  };

  /** The kept profile's session: a live window's, or the partition's when none is open. */
  const keptSession = (): Electron.Session | undefined => {
    for (const chat of chats.values()) {
      const win = chat.kept ? chat.tabs.find((t) => !t.win.isDestroyed())?.win : undefined;
      if (win) return win.webContents.session;
    }
    return electronSession?.fromPartition?.(KEPT_PARTITION);
  };

  const cookiesFor = async (host: string): Promise<Electron.Cookie[]> => {
    try { return await keptSession()?.cookies.get({ domain: host.replace(/^www\./, '') }) ?? []; } catch { return []; }
  };

  /** A site outside the task that the kept browser is signed in to asks in every mode. */
  const withSignedIn = async (chat: ChatBrowser, stop: Stop): Promise<Stop> =>
    stop.kind === 'site' && chat.kept && (await cookiesFor(stop.host)).length ? { ...stop, signedIn: true } : stop;

  /**
   * Hand the active tab to the person: a real, focusable window titled with
   * the site it is on. While it is open nothing reads, drives or captures it.
   * Closing the window gives it back (it is hidden, never destroyed).
   */
  const handOver = (chat: ChatBrowser, tab: Tab, kind: HandOver['kind'] = 'signIn'): HandOver => {
    const { win } = tab;
    const title = () => {
      if (win.isDestroyed()) return;
      const host = hostOf(tab.page.url()) || 'this site';
      win.setTitle(kind === 'takeOver' ? `${host} · You are driving · Nekko cannot see this window · close it to hand it back` : `Sign in to ${host} · Nekko cannot see this window · close it when you are done`);
    };
    const keepTitle = (event: { preventDefault(): void }) => { event.preventDefault(); title(); };
    const onNavigate = () => title();
    const onClose = (event: { preventDefault(): void }) => { event.preventDefault(); state.finish(); };
    const state: HandOver = {
      tab, kind, done: false, waiters: [],
      finish: () => {
        if (state.done) return;
        state.done = true;
        if (kind === 'takeOver') chat.returned = true;
        if (!win.isDestroyed()) {
          win.off('close', onClose);
          win.webContents.off('page-title-updated', keepTitle);
          win.webContents.off('did-navigate', onNavigate);
          win.hide();
          win.setSkipTaskbar(true);
          if (process.platform !== 'linux') win.setFocusable(false);
        }
        for (const wake of state.waiters.splice(0)) wake();
      },
    };
    win.on('close', onClose);
    win.webContents.on('page-title-updated', keepTitle);
    win.webContents.on('did-navigate', onNavigate);
    if (process.platform !== 'linux') win.setFocusable(true);
    win.setSkipTaskbar(false);
    title();
    // The one place an owned window takes focus: the person asked to sign in, or took the window.
    win.show();
    win.focus();
    return state;
  };

  /** Forget one site's sign-in in the kept browser, or every site's. Asked by the agent (after approval) or by Settings > Browser. */
  const signOut = async (site?: string): Promise<void> => {
    // Open pages hold what they loaded; close them before clearing.
    for (const [id, chat] of [...chats]) if (chat.kept) closeChat(id);
    const kept = keptSession();
    if (!kept) throw new Error('The browser that keeps sign-ins is not available.');
    if (!site) { await kept.clearStorageData(); return; }
    const cookies = await kept.cookies.get({ domain: site });
    await Promise.all(cookies.map((c) => kept.cookies.remove(`http${c.secure ? 's' : ''}://${(c.domain ?? site).replace(/^\./, '')}${c.path ?? '/'}`, c.name)));
    for (const origin of [`https://${site}`, `https://www.${site}`]) await kept.clearStorageData({ origin });
  };

  /** The sites the kept browser holds something for (Settings > Browser). */
  const signedInSites = async (): Promise<string[]> => {
    try { return sitesOfCookies(await keptSession()?.cookies.get({}) ?? []); } catch { return []; }
  };

  /** What the chat's strip shows: whether the chat has a browser that keeps sign-ins open, where it is, and who has it. */
  const taskState = (sessionId: string): WebTaskState => {
    const chat = chats.get(sessionId);
    const tab = chat?.kept ? activeTab(chat) : undefined;
    if (!chat || !tab || tab.win.isDestroyed()) return { active: false, host: '', paused: false, takenOver: false, signingIn: false };
    const held = chat.handOver && !chat.handOver.done ? chat.handOver.kind : undefined;
    return { active: true, host: hostOf(tab.page.url()), paused: !!chat.paused, takenOver: held === 'takeOver', signingIn: held === 'signIn' };
  };

  /**
   * The person's own controls, from the chat: pause and resume the task, take
   * the window and hand it back. Never reachable by the model (the tool
   * bridge has no such request), so a page cannot ask for them.
   */
  const taskControl = (sessionId: string, op: WebTaskControl): WebTaskState => {
    const chat = chats.get(sessionId);
    const tab = chat?.kept ? activeTab(chat) : undefined;
    if (!chat || !tab || tab.win.isDestroyed()) throw new Error('This chat has no web task open.');
    const held = chat.handOver && !chat.handOver.done ? chat.handOver : undefined;
    if (op === 'pause') chat.paused = true;
    else if (op === 'resume') chat.paused = false;
    else if (op === 'takeOver') {
      if (held?.kind === 'signIn') throw new Error('The sign-in window is open. Close it first.');
      if (!held) chat.handOver = handOver(chat, tab, 'takeOver');
    } else if (op === 'handBack') {
      if (held?.kind === 'takeOver') held.finish();
    } else throw new Error('Unknown web task control.');
    chat.lastUsed = Date.now();
    return taskState(sessionId);
  };

  /** The web task requests that are not page actions: where the tab is, the sign-in hand-over, signing out. */
  async function webTask(sessionId: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const op = input.op;
    if (op === 'signOut') {
      const site = typeof input.site === 'string' && input.site ? input.site : undefined;
      await signOut(site);
      return { output: site ? `Signed out of ${site}.` : 'Signed out of every site.' };
    }
    const chat = chats.get(sessionId);
    if (op === 'downloadDrop' || op === 'downloadSave') {
      const held = chat?.downloads.find((d) => d.id === input.id);
      if (!chat || !held) return { done: true };
      if (op === 'downloadDrop') { dropDownload(chat, held); return { done: true }; }
      if (typeof input.dir !== 'string' || !input.dir || typeof input.name !== 'string') throw new Error('Invalid download request.');
      if (held.state === 'progressing') {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, options.downloadPollMs ?? DOWNLOAD_POLL_MS);
          timer.unref?.();
          held.waiters.push(() => { clearTimeout(timer); resolve(); });
        });
      }
      if (held.state === 'progressing') { chat.lastUsed = Date.now(); return { done: false }; }
      if (held.state !== 'completed' || !chat.downloads.includes(held)) { dropDownload(chat, held); return { done: true }; }
      chat.downloads.splice(chat.downloads.indexOf(held), 1);
      try {
        await mkdir(input.dir, { recursive: true });
        const path = await freePath(input.dir, plainFileName(input.name));
        // The holding folder may be on another disk: copy when a rename cannot cross.
        try { await rename(held.hold, path); } catch { await copyFile(held.hold, path); await rm(held.hold, { force: true }); }
        return { done: true, path, bytes: held.bytes };
      } catch (error) {
        void rm(held.hold, { force: true }).catch(() => {});
        throw error;
      }
    }
    if (op === 'signInWait' || op === 'signInEnd') {
      const state = chat?.handOver;
      if (!state) return { done: true };
      if (op === 'signInEnd') state.finish();
      if (!state.done) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, options.signInPollMs ?? SIGN_IN_POLL_MS);
          timer.unref?.();
          state.waiters.push(() => { clearTimeout(timer); resolve(); });
        });
      }
      if (!state.done) return { done: false };
      if (chat) { chat.handOver = undefined; chat.lastUsed = Date.now(); }
      return { done: true, host: hostOf(state.tab.page.url()) };
    }
    const sites = stringList(input.sites);
    const tab = chat?.kept ? activeTab(chat) : undefined;
    const host = tab && !tab.win.isDestroyed() ? hostOf(tab.page.url()) : '';
    if (op === 'where') return { host, signedIn: host ? (await cookiesFor(host)).length > 0 : false };
    if (op !== 'signIn') throw new Error('Unknown web task request.');
    if (!chat || !tab || !sites || !host || !hostInSites(host, sites)) throw new Error("Open the sign-in page on one of the task's sites first.");
    if (!chat.handOver || chat.handOver.done) chat.handOver = handOver(chat, tab);
    return { output: `Sign-in window open for ${host}.`, host };
  }

  const describeTabs = (chat: ChatBrowser) => chat.tabs.map((tab, i) => `${i === chat.active ? '*' : ' '} [${i}] ${tab.page.url()}${tab.win.isDestroyed() ? '' : ` ${tab.win.webContents.getTitle()}`}`).join('\n') || 'No tabs open.';

  async function run(sessionId: string, input: Record<string, unknown>, trace: { mark: PhaseMark; fresh: boolean } = { mark: untimed, fresh: false }): Promise<BrowserReply> {
    const action = input.action;
    if (action === 'close') { closeChat(sessionId); return { output: 'In-app browser closed.' }; }
    if (action === 'tabs' && !chats.has(sessionId)) return { output: 'No tabs open.' };
    if (action === 'logs' && !chats.has(sessionId)) return { output: describeLogs([]) };
    if (action === 'tab_close' && !chats.has(sessionId)) return { output: 'No tabs open.' };
    const kept = stringList(input.sites) !== undefined;
    const fresh = chats.get(sessionId)?.kept !== kept;
    trace.fresh = fresh;
    const { mark } = trace;
    const chat = await ensureChat(sessionId, mark, kept);
    chat.lastUsed = Date.now();
    if (chat.handOver && !chat.handOver.done) throw new Error(heldBy(chat.handOver));
    if (chat.paused) throw new Error(PERSON_PAUSED);
    // A script can read a signed-in page's tokens and hand them to the model.
    if (chat.kept && action === 'evaluate') throw new Error('Scripts are not available in the browser that keeps your sign-ins. Use snapshot, extract or inspect to read the page.');
    // One action at a time per chat, so tab bookkeeping never interleaves.
    const act = async (): Promise<BrowserReply> => {
      const leaving = navigationStop(input);
      if (leaving) return { output: '', stop: await withSignedIn(chat, leaving) };
      if (action === 'tab_new') {
        const tab = fresh ? activeTab(chat)! : await openTab(sessionId, chat, mark);
        if (typeof input.url === 'string') { const url = input.url; return { output: await tab.renderer.hold(() => runPageAction(tab.page, { action: 'navigate', url }, mark)) }; }
        return { output: `Opened tab ${chat.active}.\n${describeTabs(chat)}` };
      }
      if (action === 'tab_switch' || action === 'tab_close') {
        const index = typeof input.tab === 'number' ? input.tab : chat.active;
        const tab = chat.tabs[index];
        if (!tab) throw new Error(`No tab ${index}. Use the tabs action to list them.`);
        if (action === 'tab_switch') { chat.active = index; return { output: describeTabs(chat) }; }
        if (chat.tabs.length === 1) { closeChat(sessionId); return { output: 'Closed the last tab; the in-app browser is closed.' }; }
        // Drop the tab before destroy(); the 'closed' handler then finds nothing to do.
        chat.tabs.splice(index, 1);
        if (chat.active >= chat.tabs.length || chat.active > index) chat.active = Math.max(0, chat.active - 1);
        chat.driver.forget(tab.win);
        tab.win.destroy();
        return { output: `Closed tab ${index}.\n${describeTabs(chat)}` };
      }
      const tab = activeTab(chat);
      if (!tab || tab.win.isDestroyed()) throw new Error('The browser tab closed; navigate again.');
      // Visibility is explicit and never activates the window or OS input.
      if (input.visible === true) tab.win.showInactive();
      if (input.visible === false) tab.win.hide();
      if (action === 'tabs') return { output: describeTabs(chat) };
      if (action === 'logs') { const text = describeLogs(tab.log); tab.log.length = 0; return { output: text }; }
      // Every page action runs with the renderer awake: a sleeping page has
      // no frames, throttled timers and no IntersectionObserver updates.
      // A step that would pay, type a password, send, delete, run a script
      // or act outside the task's sites is not taken: the engine asks first.
      const guarded = async (): Promise<BrowserReply> => {
        const stop = await findStop(tab.page, input, tab.refs);
        return stop ? { output: '', stop: await withSignedIn(chat, stop) } : pageAction(tab, chat, input, mark);
      };
      if (options.wakeFrames !== false && FRAME_ACTIONS.has(String(action))) return tab.renderer.hold(() => withFramesAwake(tab.win, guarded));
      return tab.renderer.hold(guarded);
    };
    const result = chat.queue.then(async (): Promise<BrowserReply> => {
      let reply: BrowserReply;
      try { reply = await act(); }
      catch (error) {
        // An address that is a file does not open as a page: it downloads.
        const downloads = action === 'navigate' || action === 'tab_new' ? await newDownloads(chat, true) : undefined;
        if (!downloads) throw error;
        return { output: 'The address did not open as a page: it started a download.', downloads };
      }
      if (reply.stop) return reply;
      // Said once, on the first step after the person hands the window back.
      if (chat.returned) { chat.returned = false; reply = { ...reply, output: `${PERSON_RETURNED}\n${reply.output}` }; }
      const downloads = await newDownloads(chat, action === 'click');
      return downloads ? { ...reply, downloads } : reply;
    }).finally(() => { chat.lastUsed = Date.now(); });
    chat.queue = result.catch(() => {});
    return result;
  }

  async function pageAction(tab: Tab, chat: ChatBrowser, input: Record<string, unknown>, mark: PhaseMark): Promise<BrowserReply> {
    if (input.action === 'screenshot') {
      // The native page waits for rendering before capturing its owned hidden
      // compositor, preserving real scrollbars without changing page layout.
      const png = await mark('screenshot', () => tab.page.screenshot({ type: 'png', timeout: 10_000 }));
      if (png.length > MAX_SCREENSHOT_BYTES) throw new Error('The screenshot is larger than 5 MB; use the capture tool to save it to a file instead.');
      if (png.length < 24 || png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('The page did not produce a frame; retry after it finishes rendering.');
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
      return { output: `Screenshot of tab ${chat.active} (${width}x${height}, ${tab.page.url()}). Page content only, without native window chrome.`, image: { data: png.toString('base64'), mime: 'image/png' as const, width, height } };
    }
    const output = await runPageAction(tab.page, input, mark);
    if (input.action === 'snapshot') tab.refs = refsFromSnapshot(output);
    return { output };
  }

  let recorderUrl: string | undefined;
  const recorderPath = `/recorder-${randomBytes(24).toString('hex')}`;
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    // Loopback is a secure context for getDisplayMedia. The random route is
    // only an empty recorder page, never a capability-bearing API endpoint.
    if (req.method === 'GET' && req.url === recorderPath && !req.headers.origin) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; script-src 'none'; frame-ancestors 'none'" });
      res.end('<html><body>Window recorder</body></html>'); return;
    }
    if (req.method !== 'POST' || req.url !== '/' || req.headers.authorization !== `Bearer ${token}` || req.headers.origin) {
      reply(403, { error: 'Browser bridge access denied.' }); return;
    }
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 64_000) throw new Error('Browser request too large.');
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString());
      // Not a chat's: the daemon's `workspace:add` (crates/nekkod/src/small_services.rs).
      if (input.tool === 'pickFolder') {
        if (!options.pickFolder) throw new Error('No folder picker here.');
        reply(200, { path: await options.pickFolder() }); return;
      }
      if (input.tool === 'serviceStatus') {
        if (!options.shell?.serviceStatus) throw new Error('service-unsupported: no service supervisor here');
        reply(200, options.shell.serviceStatus()); return;
      }
      if (input.tool === 'serviceRestart' || input.tool === 'servicePrepareInstall') {
        const action = input.tool === 'serviceRestart' ? options.shell?.serviceRestart : options.shell?.servicePrepareInstall;
        if (!action) throw new Error('service-unsupported: no service supervisor here');
        if (Object.keys(input).some((key) => key !== 'tool')) throw new Error('service-invalid: unexpected service arguments');
        reply(200, action()); return;
      }
      if (input.tool === 'quit') {
        if (!options.shell?.quit) throw new Error('No window shell here.');
        options.shell.quit(); reply(200, { ok: true }); return;
      }
      if (input.tool === 'nativeWindow' || input.tool === 'dialog' || input.tool === 'quitForUpdate') {
        if (!options.shell) throw new Error('No window shell here.');
        if (input.tool === 'nativeWindow') { reply(200, { handle: options.shell.nativeWindow() }); return; }
        if (input.tool === 'quitForUpdate') { options.shell.quitForUpdate(); reply(200, { ok: true }); return; }
        if (!SHELL_DIALOGS.has(input.kind)) throw new Error('Unknown dialog.');
        reply(200, { result: await options.shell.dialog(input.kind, input.options ?? {}) }); return;
      }
      const { sessionId } = input;
      if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 200) throw new Error(input.tool === 'capture' ? 'Invalid capture session' : 'Invalid browser request.');
      if (input.tool === 'webTask') { reply(200, await webTask(sessionId, input)); return; }
      if (input.tool === 'capture') {
        // Nothing sees the window the person is signing in through.
        if (chats.get(sessionId)?.handOver && !chats.get(sessionId)!.handOver!.done) throw new Error(heldBy(chats.get(sessionId)!.handOver!));
        const tab = activeTab(chats.get(sessionId));
        const owned = tab?.win;
        const capture = () => captureWindow(sessionId, input, recorderUrl, owned);
        // The owned tab may be asleep: wake it and let it paint before the capture.
        if (tab && owned && !owned.isDestroyed() && input.action === 'screenshot' && input.window_id === `nekko:${owned.id}`) {
          reply(200, await tab.renderer.hold(() => withFramesAwake(owned, async () => { await nextFrames(owned); return capture(); }))); return;
        }
        reply(200, await capture()); return;
      }
      validateBrowserInput(input);
      if (input.action === 'navigate' && !isAllowedNavigation(input.url)) throw new Error('Only HTTP(S) pages can be opened.');
      if (!options.onTiming) { reply(200, await run(sessionId, input)); return; }
      const started = performance.now();
      const { mark, phases } = phaseRecorder();
      const trace = { mark, fresh: false };
      const emit = (ok: boolean, body: unknown) => {
        const timing: BrowserTiming = { action: String(input.action), fresh: trace.fresh, ok, totalMs: Math.round((performance.now() - started) * 1000) / 1000, phases, responseBytes: Buffer.byteLength(JSON.stringify(body)) };
        try { options.onTiming!(timing); } catch { /* diagnostics never fail a request */ }
      };
      try {
        const result = await run(sessionId, input, trace);
        emit(true, result); reply(200, result);
      } catch (error) { const body = { error: errorLine(error) }; emit(false, body); reply(400, body); }
    } catch (error) { reply(400, { error: errorLine(error) }); }
  });
  server.requestTimeout = 30_000;
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Browser bridge did not start.');
  recorderUrl = `http://127.0.0.1:${address.port}${recorderPath}`;
  return { url: `http://127.0.0.1:${address.port}/`, token, signedInSites, signOut, taskState, taskControl, close: () => { clearInterval(reaper); for (const id of [...chats.keys()]) closeChat(id); if (holdDir) { try { rmSync(holdDir, { recursive: true, force: true }); } catch { /* the OS clears its temp folder */ } } server.close(); } };
}
