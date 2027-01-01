// First, so every module below sees the real packaging state in dev.
import './devRuntime.js';
import { timeFirstWindow } from './launchTiming.js';
import { readThemeMirror, writeThemeMirror } from './themeMirror.js';
import { LANGUAGE_CHANNEL, packWords, setShellLanguage, tx } from '../shellTexts.js';
import { pickLanguage, supportedLanguage, type Language } from '../languages.js';
import { NOTIFICATION_VISIBILITY_CHANNEL, visibleNotificationSession, visibleNotificationView, notificationWindowContext, trustedNotificationReporter } from '../notificationVisibility.js';
import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu, Notification, powerMonitor, screen, session, shell, systemPreferences } from 'electron';
import { controlArguments, sessionArgument, siteArgument, WEB_TASK_CONTROL_CHANNEL, WEB_TASK_SIGN_OUT_CHANNEL, WEB_TASK_SITES_CHANNEL, WEB_TASK_STATE_CHANNEL } from '../webTaskBrowser.js';
import { clearAppCaches, START_FRESH_CHANNEL, startFresh, STORAGE_CLEAR_CACHES_CHANNEL } from '../storageCaches.js';
import { fileURLToPath } from 'url';
import { join, resolve, sep } from 'path';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { defaultUserDataDir } from '@nekko-agent/profile/user-data';
import { brandEnv, IpcChannels, IpcEvents, type AppSettings } from '@nekko-agent/shared';
import { pickFolderDialog, registerIpc, shellBridge } from './ipc.js';
import { fixedWindowBounds, initialWindowBounds, loadWindowBounds, MIN_WINDOW, saveWindowBounds, setWindowStateDir } from './windowState.js';
import { registerDevLaunch } from './devLaunchProcess.js';
import { startMonitorFeed } from './monitorFeed.js';
import { openMonitorTerminal } from './monitorTerminal.js';
import { preservePackagedProfile, useStagingProfile, windowsAppDetails, windowsAppId } from './appIdentity.js';
import { clearStagingProfile, planProfileMove, runProfileMove } from './profileMove.js';
import { resolveAppIcon } from './appIcon.js';
import { handOverToInstaller, shouldHandOver } from './linuxSetup.js';
import { desktopVersion } from './appVersion.js';
import { EngineProcess } from './engine-process.js';
import { guardModFrames, guardPermissions, handleModProtocol, registerModScheme, watchFrameInput, focusedFrameIndex } from './modProtocol.js';
import { startAppLog } from './appLog.js';
import { createDesktopTray } from './tray.js';
import { createTrayCompanion } from './trayCompanion.js';
import { createMemoryWatch } from './memoryWatch.js';
import { createForegroundGuard, holdNotices, type ForegroundGuard } from './foregroundGuard.js';
import { startAgentBrowser } from './agentBrowser.js';
import { nameAppToPlayers } from './embedReferrer.js';
import { guardSession } from './connectionsGuard.js';
import { registerArtifactPreview } from './artifactPreview.js';
import { guardPreviewFrames, registerHtmlPreview, type HtmlPreviewPages } from './htmlPreview.js';
import { registerLibraryThumbnails } from './libraryThumbnails.js';
import { registerSharedFiles } from './sharedFiles.js';
import { offerLegacyCleanup } from './legacyPrompt.js';
import { createCloseIntent, readWParam, WM_CLOSE, WM_SYSCOMMAND } from './closeIntent.js';
import { startMainNotifications, createNativeNotificationPoster } from './notifications.js';
import { BILLING_NOTICE_CHANNEL, BILLING_NOTIFICATION_LINK, billingNotificationFor } from '../billingNotifications.js';
import { runCeremonyWindow } from './webauthnWindow.js';
import { configurePlatformAuthenticator } from './webauthnPlatform.js';
import { WEBAUTHN_CEREMONY_CHANNEL } from '../webauthnCeremony.js';
import { createDisplayWindows, type DisplayWindows, type SpacesApi } from './displayWindows.js';
import { createScreenAccess } from './screenAccess.js';
import { setScreenGate } from './windowCapture.js';
import { SCREEN_ACCESS_NEEDED_EVENT, SCREEN_ACCESS_REQUEST_CHANNEL, SCREEN_ACCESS_SETTINGS_CHANNEL, SCREEN_ACCESS_SETTINGS_URL, SCREEN_ACCESS_STATE_CHANNEL } from '../screenAccess.js';
import { readSpaces, switchDesktop } from './spaces.js';
import {
  DISPLAY_ARG, DISPLAYS_CHANGED_EVENT, DISPLAYS_CLAIM_CHANNEL, DISPLAYS_LIST_CHANNEL, DISPLAYS_PLACED_EVENT,
  DISPLAYS_PLACEMENT_CHANNEL, DISPLAYS_REPORT_CHANNEL, DISPLAYS_TOGGLE_CHANNEL, MAIN_KEY,
  DISPLAYS_DESKTOP_CHANNEL, DISPLAYS_GO_CHANNEL, DISPLAYS_SPACES_MODE_CHANNEL, type GoTarget,
} from '../displayWindows.js';
const applicationWindows = new Set<number>();
/** What each window last saw of the mouse and Tab, plugin frames included. */
const frameInputs = new Map<number, ReturnType<typeof watchFrameInput>>();

let desktopTray: ReturnType<typeof createDesktopTray> | null = null;
let quitting = false;
let mainWindow: BrowserWindow | null = null;
let launchReady: number | undefined;
let trayCompanion: ReturnType<typeof createTrayCompanion> | undefined;
let memoryWatch: ReturnType<typeof createMemoryWatch> | undefined;
let stopNotifications: (() => void) | undefined;
let nativeNotifications: ReturnType<typeof createNativeNotificationPoster> | undefined;
const notificationSessions = new Map<number, string | null>();
/** Each window's view on screen, so a workflow run notice stays quiet on the Workflows view. */
const notificationViews = new Map<number, string | null>();

/** Holds native notices while an exclusive-fullscreen game is in front (foregroundGuard.ts). */
let foreground: ForegroundGuard | undefined;

/** Restore, show and focus `win`. */
function raise(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function showWindow(): void {
  trayCompanion?.dismiss();
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!win) { createWindow(); return; }
  raise(win);
}

/**
 * Show the window in answer to a notification click. Windows can refuse a
 * background app the foreground and only flash its taskbar button; a moment
 * always-on-top puts the window in front either way.
 */
function showWindowOverOthers(): void {
  const win = process.platform === 'win32' && mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  win?.setAlwaysOnTop(true);
  showWindow();
  win?.setAlwaysOnTop(false);
}

/** The engine (nekkod); set once the app is ready. */
let engine: EngineProcess | null = null;
/** Settings > Connections, for the pages Chromium loads itself (connectionsGuard.ts). */
const readConnections = async () => (await engine?.call<AppSettings>(IpcChannels.settingsGet))?.connections;
const webviewGuests = new Set<number>();
let previewPages: HtmlPreviewPages | null = null;
// Opt-in crash reports (telemetry.rs drops them while reports are off). A
// monitor only: Node still crashes the way it did.
process.on('uncaughtExceptionMonitor', (err) => {
  // The class and message; nekkod keeps only the first line and the frames' names.
  void engine?.call(IpcChannels.telemetryCapture, 'error', { source: 'main', message: `${err?.name || 'Error'}: ${String(err?.message ?? err)}`, stack: String(err?.stack ?? '') }).catch(() => {});
});
let webviewGuarded = false;
/** True once the engine has been stopped for quit, so the second quit goes through. */
let engineStopped = false;
import {
  DEEP_LINKS_READY_CHANNEL,
  PAGE_RELOADING_EVENT,
  RELOAD_FADE_MS,
  TITLEBAR_HEIGHT,
  TITLEBAR_OVERLAY_CHANNEL,
  type TitleBarOverlayTheme,
  SYSTEM_LANGUAGES_ARG,
  FRAME_INPUT_CHANNEL,
} from '../windowChrome.js';

if (process.env.ELECTRON_RUN_AS_NODE) {
  // electron-vite spawns the binary with the caller's env, and this var turns
  // it into plain Node: no `app`, no BrowserWindow, and the first real API
  // call dies with a confusing stack. Say so
  // plainly instead.
  console.error('ELECTRON_RUN_AS_NODE is set: Nekko Agent must run as Electron, not Node. Unset it and retry.');
  process.exit(1);
}

// Linux: an AppImage's first run from Downloads installs itself through the
// installer card, which opens the installed copy (linuxSetup.ts).
if (shouldHandOver({ platform: process.platform, packaged: app.isPackaged, env: process.env, argv: process.argv }) && handOverToInstaller(process.resourcesPath, process.env.APPIMAGE!)) {
  // Nothing has started yet (no window, no engine), so there is nothing to close.
  process.exit(0);
}

const appVersion = desktopVersion({ isPackaged: app.isPackaged, version: app.getVersion(), appPath: app.getAppPath() });
app.setName('Nekko Agent');
// Before any window or notification, which would otherwise carry Electron's default.
if (process.platform === 'win32') app.setAppUserModelId(windowsAppId(app.isPackaged));
registerDevLaunch(app);
// Scripted demos (scripts/demo): the runner finds elements over this local
// debugging port and moves the real cursor to them. Dev builds only, and only
// when asked for: an installed app never opens it.
const demoPort = process.env.NEKKO_DEMO_DEBUG_PORT;
if (!app.isPackaged && demoPort && /^\d+$/.test(demoPort)) {
  app.commandLine.appendSwitch('remote-debugging-port', demoPort);
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
}
const profilePlaces = { previousProfile: app.getPath('userData'), appData: app.getPath('appData') };
// Decided before Chromium opens a profile: an older one can only move into a data folder nothing has open.
const profileMove = planProfileMove(profilePlaces);
if (profileMove) {
  useStagingProfile(app);
} else {
  preservePackagedProfile(app);
  clearStagingProfile();
}

/**
 * What the native buttons look like before the renderer has told us the theme.
 *
 * Dark `--paper` and `--ink-soft`, because the window is created with a dark
 * background and a light-themed overlay would flash white in the corner for
 * the frame or two before the page mounts.
 */
const DEFAULT_OVERLAY: TitleBarOverlayTheme = { color: '#0b0c14', symbolColor: '#a3a4b6' };

/**
 * The URL scheme other apps use to reach Nekko Agent
 * (`nekko-agent://hypergate/connect`).
 */
const PROTOCOLS = ['nekko-agent'] as const;
const isWindowLink = (url: string | null) => url === 'nekko-agent://open' || url === 'nekko-agent://open/';

/**
 * An `nekko-agent://` URL waiting for a window to hand it to.
 *
 * A cold launch *from* a link arrives before the renderer exists, so the link
 * is parked here and replayed once the page says it is listening. Only the
 * newest is kept: these are commands, and a queue of stale ones fired at once
 * is not what anybody clicked.
 */
let pendingLink: string | null = null;

/**
 * The main window's page has said it is listening for links
 * (`DEEP_LINKS_READY_CHANNEL`). A finished load is not enough: React attaches
 * the listeners in effects that can run after it, and a link sent before
 * then is dropped.
 */
let linksReady = false;

/** Pick an `nekko-agent://` URL out of a command line (Windows and Linux pass it as an argument). */
function linkFromArgv(argv: string[]): string | null {
  return argv.find((a) => PROTOCOLS.some((scheme) => a.startsWith(`${scheme}://`))) ?? null;
}

/**
 * Send a deep link to the window, or hold it until one is ready.
 *
 * Also raises the window: the point of the link is that the user clicked
 * something in *another* app and expects Nekko Agent to come forward and show them
 * the result.
 */
function deliverLink(url: string): void {
  // The monitor link opens the window, not a route inside it. Startup already
  // creates the window if a link arrives before the engine exists.
  if (isWindowLink(url)) {
    if (engine && !quitting) showWindowOverOthers();
    return;
  }
  trayCompanion?.dismiss();
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!win || win.webContents.isLoading() || !linksReady) {
    pendingLink = url;
    if (!win) createWindow();
    return;
  }
  raise(win);
  win.webContents.send(IpcEvents.deepLink, url);
}

/** Send the held link, once the main window's page is listening. */
function flushPendingLink(win: BrowserWindow): void {
  if (!pendingLink || !linksReady || win !== mainWindow || win.isDestroyed()) return;
  const url = pendingLink;
  pendingLink = null;
  win.webContents.send(IpcEvents.deepLink, url);
}

/**
 * macOS keeps the system menu bar. Electron's default app menu is kept for
 * everything else, but its "Nekko Agent" menu gains Settings… (⌘,), its
 * About item opens the in-app About page instead of the stock panel, View
 * has no zoom items, and Help holds Send Feedback….
 */
function installMacAppMenu(): void {
  const send = (url: string) => () => deliverLink(url);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { label: tx('About {app}', { app: app.name }), click: send('nekko-agent://about') },
        { type: 'separator' },
        { label: tx('Settings…'), accelerator: 'Cmd+,', click: send('nekko-agent://settings') },
        { type: 'separator' },
        { role: 'services', label: tx('Services') },
        { type: 'separator' },
        { role: 'hide', label: tx('Hide {app}', { app: app.name }) },
        { role: 'hideOthers', label: tx('Hide Others') },
        { role: 'unhide', label: tx('Show All') },
        { type: 'separator' },
        { role: 'quit', label: tx('Quit {app}', { app: app.name }) },
      ],
    },
    { role: 'editMenu', label: tx('Edit') },
    // The stock View menu's zoom items would catch ⌘+ and ⌘− before the page
    // and zoom past Settings' text size; the page steps that setting itself.
    { label: tx('View'), submenu: [{ role: 'reload', label: tx('Reload') }, { role: 'forceReload', label: tx('Force Reload') }, { role: 'toggleDevTools', label: tx('Toggle Developer Tools') }, { type: 'separator' }, { role: 'togglefullscreen', label: tx('Toggle Full Screen') }] },
    { role: 'windowMenu', label: tx('Window') },
    { role: 'help', label: tx('Help'), submenu: [{ label: tx('Send Feedback…'), click: send('nekko-agent://feedback?from=menu') }] },
  ]));
}

/** The tray, the menu bar and notifications in `lang`, redrawn once its words are read. */
async function applyShellLanguage(lang: Language, pack?: Record<string, string>): Promise<void> {
  await setShellLanguage(lang, pack);
  if (process.platform === 'darwin') installMacAppMenu();
  desktopTray?.languageChanged();
}

/** The language chosen in the saved settings, until the page reports the one it is in. */
function savedLanguage(dir: string): unknown {
  try { return (JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Partial<AppSettings>).language; }
  catch { return undefined; }
}

function resolveWindowIcon(): string | undefined {
  return resolveAppIcon(__dirname, app.isPackaged);
}

/** A Windows toast loads its image itself, so a packaged icon has to leave app.asar. */
function toastIconFile(): string | undefined {
  const icon = resolveWindowIcon();
  if (!icon) return undefined;
  try {
    const file = join(app.getPath('userData'), 'notification-icon.png');
    writeFileSync(file, readFileSync(icon));
    return file;
  } catch { return undefined; }
}

/**
 * An app window: the whole UI, with the app's own title strip. The main window
 * and every multi-monitor screen window are made here, so they share the
 * preload, the navigation guards and the webview hardening.
 */
function newAppWindow(bounds: { x?: number; y?: number; width: number; height: number }, displayId?: string): BrowserWindow {
  // The last theme the page resolved (#5017), so the window is not the default colour while the page loads.
  const saved = readThemeMirror(app.getPath('userData'));
  const win = new BrowserWindow({
    ...bounds,
    // A screen window starts as a thin strip and swipes open, so it cannot
    // have the main window's floor.
    minWidth: displayId ? undefined : MIN_WINDOW.width,
    minHeight: displayId ? undefined : MIN_WINDOW.height,
    show: false,
    backgroundColor: saved?.paper ?? DEFAULT_OVERLAY.color,
    icon: resolveWindowIcon(),
    // One bar, not three. The app draws its own title strip (see
    // `windowChrome.ts`), so the OS contributes buttons and nothing else: no
    // title bar and no File/Edit/View/Window strip stacked above the UI.
    titleBarStyle: 'hidden',
    // macOS keeps its traffic lights; centre them in our strip so they sit on
    // the wordmark's line. Windows and Linux get the Window Controls Overlay,
    // painted in the app's own background so the buttons read as part of the
    // page rather than as a frame around it.
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 14, y: (TITLEBAR_HEIGHT - 16) / 2 } }
      : { titleBarOverlay: { color: saved?.color ?? DEFAULT_OVERLAY.color, symbolColor: saved?.symbolColor ?? DEFAULT_OVERLAY.symbolColor, height: TITLEBAR_HEIGHT } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      // Enable <webview> for the in-app browser pane (BrowserPane).
      webviewTag: true,
      additionalArguments: [
        `${SYSTEM_LANGUAGES_ARG}${app.getPreferredSystemLanguages().join(',')}`,
        ...(displayId ? [`${DISPLAY_ARG}${displayId}`] : []),
      ],
    },
  });
  if (process.platform === 'win32') win.setAppDetails(windowsAppDetails(app.isPackaged, process.execPath));
  return win;
}

/** Whether an address is the app's own page. */
function isRendererUrl(url: string): boolean {
  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  try {
    if (rendererUrl) return new URL(url).origin === new URL(rendererUrl).origin;
    if (!url.startsWith('file://')) return false;
    const target = resolve(fileURLToPath(url));
    const rendererDir = resolve(join(__dirname, '../renderer'));
    return target === rendererDir || target.startsWith(`${rendererDir}${sep}`);
  } catch {
    return false;
  }
}

/** Everything an app window's page needs, main window or screen window alike. */
function wireAppWindow(win: BrowserWindow): void {
  // Reload and devtools used to hang off the View menu. The menu is gone, the
  // shortcuts people reach for shouldn't be, so bind the two that were worth
  // keeping directly. Everything else in that menu duplicated a shortcut the
  // app already owns (see `shortcuts.ts`) or a gesture Chromium handles itself.
  let reloading = false;
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    const key = input.key.toLowerCase();
    if (key === 'f12' || (mod && input.shift && key === 'i')) {
      event.preventDefault();
      win.webContents.toggleDevTools();
    } else if (mod && key === 'r') {
      event.preventDefault();
      if (reloading || input.isAutoRepeat) return;
      reloading = true;
      // The page fades its cover in first. The timer is here, not there, so a stuck page still reloads.
      win.webContents.send(PAGE_RELOADING_EVENT, RELOAD_FADE_MS);
      setTimeout(() => {
        reloading = false;
        if (!win.isDestroyed()) win.webContents.reload();
      }, RELOAD_FADE_MS);
    }
  });

  applicationWindows.add(win.webContents.id);
  const windowId = win.webContents.id;
  const forgetVisibility = () => { notificationSessions.delete(windowId); notificationViews.delete(windowId); };
  win.once('closed', () => { applicationWindows.delete(windowId); frameInputs.delete(windowId); forgetVisibility(); });
  win.webContents.on('did-start-loading', forgetVisibility);
  win.webContents.on('render-process-gone', forgetVisibility);
  // Plugin frames stay on their own plugin's files (#4337).
  guardModFrames(win.webContents);
  // An offline HTML preview stays on its folder's pages: an address it left for could carry what it read.
  guardPreviewFrames(win.webContents, (url) => previewPages?.pageOf(url) ?? null);
  frameInputs.set(windowId, watchFrameInput(win.webContents, { contentOrigin: () => win.getContentBounds(), zoom: () => win.webContents.getZoomFactor() }));
  // The app makes no WebRTC calls, so no frame sends UDP outside a proxy (#4337).
  // That leaves TCP: a plugin's page has no peer connections at all (modProtocol.ts).
  win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  win.webContents.setWindowOpenHandler(({ url }) => {
    // The click comes from this foreground desktop window, not the background daemon.
    // The default browser decides how to reuse its windows and tabs.
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url, { activate: true }).catch(console.warn);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isRendererUrl(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
  // The browser pane's pages share the default session: guard only theirs.
  win.webContents.on('did-attach-webview', (_event, guest) => {
    webviewGuests.add(guest.id);
    guest.once('destroyed', () => webviewGuests.delete(guest.id));
    // A window of its own would be outside the pane's Connections switch, so a link that asks for one opens in the pane.
    guest.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void guest.loadURL(url).catch(() => undefined);
      return { action: 'deny' };
    });
    if (!webviewGuarded) {
      webviewGuarded = true;
      guardSession(guest.session, 'browser-pane', readConnections, (id: number | undefined) => id != null && webviewGuests.has(id));
    }
  });
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!/^https?:\/\//i.test(params.src) && params.src !== 'about:blank') {
      event.preventDefault();
      return;
    }
    delete webPreferences.preload;
    // The pane is guarded in the default session only.
    delete webPreferences.partition;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.webSecurity = true;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
  });

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

/** A multi-monitor screen window: the whole app on another screen, closed (not hidden) with its X. */
function createScreenWindow(displayId: string, bounds: { x: number; y: number; width: number; height: number }): BrowserWindow {
  const win = newAppWindow(bounds, displayId);
  wireAppWindow(win);
  return win;
}

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) { showWindow(); return; }
  // A first launch is sized to the screen before the window exists, so it
  // appears at that size rather than visibly growing into it.
  const area = screen.getPrimaryDisplay().workArea;
  const { maximized, ...bounds } = fixedWindowBounds(process.env.NEKKO_WINDOW_SIZE, area) ?? loadWindowBounds() ?? initialWindowBounds(area);
  const win = newAppWindow(bounds);

  mainWindow = win;
  if (launchReady !== undefined) {
    const created = process.getCreationTime();
    if (created != null) timeFirstWindow(win, created, launchReady);
    launchReady = undefined;
  }
  win.once('closed', () => { if (mainWindow === win) mainWindow = null; });
  win.on('ready-to-show', () => {
    if (maximized) win.maximize();
    win.show();
    // Without focus, Windows may leave a window opened from a terminal behind
    // others, flashing in the taskbar instead of coming to the front.
    win.focus();
  });
  const closeIntent = createCloseIntent();
  if (process.platform === 'win32') {
    win.hookWindowMessage(WM_SYSCOMMAND, (wParam) => closeIntent.sysCommand(readWParam(wParam)));
    win.hookWindowMessage(WM_CLOSE, () => closeIntent.closeMessage());
  }
  win.on('close', event => {
    const external = closeIntent.takeExternal();
    if (quitting || !desktopTray) return;
    event.preventDefault();
    // Another program asked the app to exit (`taskkill` without /F, as
    // `nekko-agent migrate` and installers do): quit for real, through the
    // clean engine shutdown, rather than hide into the tray.
    if (external) { app.quit(); return; }
    void trayCompanion?.closeWindow(() => { saveWindowBounds(win.isMaximized() ? { ...win.getNormalBounds(), maximized: true } : win.getBounds()); win.hide(); });
  });

  // A link that arrived before the page could listen (a cold launch from a
  // notification or Hypergate's Connect button) is replayed the moment it can:
  // when the page says it is listening, or when a load that held a link while
  // the page was already listening finishes. A new document listens afresh.
  linksReady = false;
  win.webContents.on('did-navigate', () => { if (mainWindow === win) linksReady = false; });
  win.webContents.on('render-process-gone', () => { if (mainWindow === win) linksReady = false; });
  win.webContents.on('did-finish-load', () => flushPendingLink(win));

  // Persist size/position (debounced) so the window reopens where it was.
  let saveTimer: NodeJS.Timeout | undefined;
  const persist = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (win.isDestroyed() || win.isMinimized()) return;
      // A maximised window keeps its restored size, so un-maximising next run still works.
      const maximized = win.isMaximized();
      saveWindowBounds({ ...(maximized ? win.getNormalBounds() : win.getBounds()), ...(maximized ? { maximized } : {}) });
      // Dragged onto another screen: that screen's own window (if any) goes,
      // and the old screen becomes switchable.
      displayWindows?.mainMoved();
    }, 400);
  };
  win.on('resize', persist);
  win.on('move', persist);
  win.on('maximize', persist);
  win.on('unmaximize', persist);
  // Hidden to the tray: the other screens' windows go with it, and come back with it.
  win.on('hide', () => displayWindows?.setVisible(false));
  win.on('show', () => displayWindows?.setVisible(true));
  win.on('focus', () => displayWindows?.mainFocused());

  wireAppWindow(win);
}

/**
 * Multi-monitor: the screen windows and the channels the Screens dropdown and
 * new-agent placement use. Only app windows may call them.
 */
let displayWindows: DisplayWindows | null = null;
function registerDisplayWindows(dataDir: string): void {
  const windows = createDisplayWindows({
    screen,
    dataDir,
    mainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
    createWindow: (id, bounds) => createScreenWindow(id, bounds),
    broadcast: (state) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && applicationWindows.has(win.webContents.id)) win.webContents.send(DISPLAYS_CHANGED_EVENT, state(win.webContents.id));
      }
    },
    spaces: process.platform === 'darwin' ? macSpaces() : undefined,
    placed: (key, sessionId) => {
      const target = key === MAIN_KEY ? mainWindow : windows.windowFor(key);
      if (target && !target.isDestroyed()) target.webContents.send(DISPLAYS_PLACED_EVENT, sessionId);
    },
  });
  displayWindows = windows;
  const trusted = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => applicationWindows.has(e.sender.id);
  // Screen Recording: the chat asks before macOS does (`../screenAccess.ts`).
  const screenAskedFile = join(app.getPath('userData'), 'screen-access.json');
  const screenAccess = createScreenAccess({
    platform: process.platform,
    status: () => systemPreferences.getMediaAccessStatus('screen'),
    trigger: () => desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }),
    asked: () => { try { return JSON.parse(readFileSync(screenAskedFile, 'utf8')).asked === true; } catch { return false; } },
    markAsked: () => { try { writeFileSync(screenAskedFile, JSON.stringify({ asked: true, at: new Date().toISOString() })); } catch { /* asked again next time */ } },
    broadcast: (needed) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && applicationWindows.has(w.webContents.id)) w.webContents.send(SCREEN_ACCESS_NEEDED_EVENT, needed); },
    openUrl: (url) => shell.openExternal(url),
    settingsUrl: SCREEN_ACCESS_SETTINGS_URL,
  });
  setScreenGate((sessionId) => screenAccess.need(sessionId));
  ipcMain.handle(SCREEN_ACCESS_STATE_CHANNEL, (e) => { if (!trusted(e)) throw new Error('untrusted'); return screenAccess.state(); });
  ipcMain.handle(SCREEN_ACCESS_REQUEST_CHANNEL, (e) => { if (!trusted(e)) throw new Error('untrusted'); return screenAccess.request(); });
  ipcMain.handle(SCREEN_ACCESS_SETTINGS_CHANNEL, (e) => { if (!trusted(e)) throw new Error('untrusted'); return screenAccess.openSettings(); });
  ipcMain.handle(FRAME_INPUT_CHANNEL, (e) => {
    if (!trusted(e)) throw new Error('untrusted');
    return { last: frameInputs.get(e.sender.id)?.() ?? null, assistive: app.accessibilitySupportEnabled, focused: focusedFrameIndex(e.sender) };
  });
  ipcMain.handle(DISPLAYS_LIST_CHANNEL, (e) => { if (!trusted(e)) throw new Error('untrusted'); return windows.state(e.sender.id); });
  ipcMain.handle(STORAGE_CLEAR_CACHES_CHANNEL, (e) => { if (!trusted(e)) throw new Error('untrusted'); return clearAppCaches(session.defaultSession); });
  ipcMain.handle(START_FRESH_CHANNEL, (e) => {
    const asking = BrowserWindow.fromWebContents(e.sender);
    if (!trusted(e) || !asking) throw new Error('untrusted');
    const keep = mainWindow && !mainWindow.isDestroyed() ? mainWindow : asking;
    const others = BrowserWindow.getAllWindows().filter((w) => w !== keep && !w.isDestroyed() && applicationWindows.has(w.webContents.id));
    return startFresh(keep, others, session.defaultSession);
  });
  ipcMain.handle(DISPLAYS_TOGGLE_CHANNEL, (e, id: unknown, on: unknown, reducedMotion: unknown) => {
    if (!trusted(e) || typeof id !== 'string') throw new Error('bad request');
    windows.toggle(id, on === true, reducedMotion === true);
    return windows.state(e.sender.id);
  });
  ipcMain.handle(DISPLAYS_PLACEMENT_CHANNEL, (e, placement: unknown) => {
    if (!trusted(e)) throw new Error('untrusted');
    windows.setPlacement(placement === 'main-first' ? 'main-first' : 'empty-first');
    return windows.state(e.sender.id);
  });
  ipcMain.handle(DISPLAYS_CLAIM_CHANNEL, (e, sessionId: unknown, mode: unknown) => {
    if (!trusted(e) || typeof sessionId !== 'string') throw new Error('bad request');
    return windows.claim(e.sender.id, sessionId, mode === 'self' || mode === 'place' ? mode : 'auto');
  });
  ipcMain.handle(DISPLAYS_DESKTOP_CHANNEL, async (e, id: unknown, on: unknown) => {
    if (!trusted(e) || typeof id !== 'string') throw new Error('bad request');
    await windows.toggleDesktop(id, on === true);
    return windows.state(e.sender.id);
  });
  ipcMain.handle(DISPLAYS_SPACES_MODE_CHANNEL, (e, mode: unknown) => {
    if (!trusted(e)) throw new Error('untrusted');
    windows.setSpacesMode(mode === 'switch' ? 'switch' : 'arrive');
    return windows.state(e.sender.id);
  });
  ipcMain.handle(DISPLAYS_GO_CHANNEL, (e, target: unknown) => {
    if (!trusted(e)) throw new Error('untrusted');
    const t = (target && typeof target === 'object' ? target : {}) as Record<string, unknown>;
    const n = typeof t.n === 'number' && Number.isInteger(t.n) && t.n > 0 && t.n < 100 ? t.n : null;
    const go: GoTarget | null = t.kind === 'screen' && n ? { kind: 'screen', n }
      : t.kind === 'desktop' && n ? { kind: 'desktop', n }
      : t.kind === 'desktop' && (t.step === 1 || t.step === -1) ? { kind: 'desktop', step: t.step } : null;
    if (!go) throw new Error('bad request');
    return windows.go(go);
  });
  ipcMain.on(DISPLAYS_REPORT_CHANNEL, (e, panes: unknown) => { if (trusted(e) && typeof panes === 'number') windows.report(e.sender.id, panes); });
  windows.start();
}

/** macOS desktops for the screen windows: live prefs, Accessibility, keystroke switching, the switch notification. */
function macSpaces(): SpacesApi {
  return {
    read: () => readSpaces(),
    trusted: (prompt) => systemPreferences.isTrustedAccessibilityClient(prompt),
    switchTo: (from, to) => switchDesktop(from, to),
    onChange: (listener) => { systemPreferences.subscribeWorkspaceNotification('NSWorkspaceActiveSpaceDidChangeNotification', listener); },
  };
}

/**
 * Keep the native buttons the same colour as the strip they sit in.
 *
 * The renderer owns the theme (system, light, dark, plus a user accent), so it
 * is the only side that knows what `--paper` currently resolves to; without
 * this the buttons stay dark after the app goes light.
 */
function registerTitleBarOverlaySync(): void {
  ipcMain.on(TITLEBAR_OVERLAY_CHANNEL, (e, theme: TitleBarOverlayTheme) => {
    // Kept for the next launch's window colours; validated as hex before it is written.
    void writeThemeMirror(app.getPath('userData'), theme);
    if (process.platform === 'darwin') return;
    const win = BrowserWindow.fromWebContents(e.sender);
    try {
      win?.setTitleBarOverlay({ color: theme.color, symbolColor: theme.symbolColor, height: TITLEBAR_HEIGHT });
    } catch {
      /* the platform has no overlay to repaint */
    }
  });
}

/**
 * Register `nekko-agent://` with the OS and make sure a link reaches the app that
 * is already open.
 *
 * The single-instance lock is what makes that true: without it the OS answers
 * a link by starting a *second* Nekko Agent on the same data directory, two hosts
 * writing one settings file. With it, the second process hands its argument to
 * the first and exits. Returns false when another instance already holds the
 * lock, meaning this process should quit immediately.
 */
function claimSingleInstance(): boolean {
  // In development the executable is Electron itself, so the registration has
  // to name the script too or the OS would launch a bare Electron shell.
  for (const scheme of PROTOCOLS) {
    if (process.defaultApp) {
      if (process.argv.length >= 2) app.setAsDefaultProtocolClient(scheme, process.execPath, [resolve(process.argv[1])]);
    } else {
      app.setAsDefaultProtocolClient(scheme);
    }
  }

  if (!app.requestSingleInstanceLock()) return false;

  app.on('second-instance', (_e, argv) => {
    const link = linkFromArgv(argv);
    if (link) {
      deliverLink(link);
      return;
    }
    // Launched again without a link: the user asked for Nekko Agent, so show the
    // window they already have rather than doing nothing at all.
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    if (win) {
      raise(win);
    } else if (engine) {
      createWindow();
    }
  });

  // macOS delivers links as an event, not as an argument, whether the app was
  // already running or was launched by the click.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    deliverLink(url);
  });

  return true;
}

/**
 * Settings → Security's security keys and passkeys (SK-4): WebAuthn runs in
 * a small loopback window (webauthnWindow.ts), since the app's `file://`
 * page has no origin WebAuthn accepts. Only the app's own windows may ask.
 */
function registerWebAuthnCeremony(): void {
  // Electron services no platform-authenticator request until this is called,
  // so without it the passkey ceremony never prompts for Touch ID.
  configurePlatformAuthenticator(app, process.platform, (e) => console.warn('The Touch ID authenticator could not be turned on; passkeys on this computer will be unavailable.', e));
  ipcMain.handle(WEBAUTHN_CEREMONY_CHANNEL, (event, request: unknown) => {
    if (!applicationWindows.has(event.sender.id)) throw new Error('untrusted');
    const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    return runCeremonyWindow(request, {
      openWindow: (title) => new BrowserWindow({
        parent,
        modal: !!parent,
        title,
        width: 420,
        height: 300,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        show: false,
        autoHideMenuBar: true,
        backgroundColor: DEFAULT_OVERLAY.color,
        icon: resolveWindowIcon(),
        webPreferences: {
          // Its own session, so the page shares nothing with the app. Persistent
          // rather than in-memory because Electron keeps the Touch ID metadata
          // secret in the prefs of whichever session ran the ceremony: an
          // in-memory session has no folder of its own, so it writes that secret
          // to the app's own Preferences file. Both sessions then flush there on
          // the way out of every quit and the last writer wins, which orphans
          // every registered passkey at the next launch. The page
          // itself still keeps nothing: it is one static document with a CSP that
          // allows no script, no storage and no permission.
          partition: 'persist:nekko-webauthn',
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          devTools: !app.isPackaged,
        },
      }),
    });
  });
}

/** False in a second copy launched by a link; that one hands over and exits. */
const isPrimary = claimSingleInstance();
// Plugin frames' scheme must be known before the app is ready (#4333).
registerModScheme();
if (!isPrimary) app.quit();

app.whenReady().then(async () => {
  if (!isPrimary) return;
  if (process.env.NEKKO_LAUNCH_TIMING === '1') launchReady = Date.now();
  // No File/Edit/View/Window bar: it cost a whole strip of chrome above the UI
  // to duplicate shortcuts the app already owns. macOS keeps its menu — there
  // it lives in the system bar rather than in the window, and ⌘Q/⌘H/⌘W come
  // from it.
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  else installMacAppMenu();

  // An older profile moves in first, on a launch of its own: this process runs on a
  // throwaway profile, and the app starts again on the moved one.
  if (profileMove) {
    const moved = runProfileMove(profileMove, profilePlaces, {
      choose: ({ dataDir: to, sources }) => {
        const pick = dialog.showMessageBoxSync({ type: 'question', title: 'Move Nekko Agent data', message: `Choose the profile to move into ${to}`, detail: `Close all other Nekko Agent desktop, web and CLI instances first. Settings, sessions and managed model files will move to ${to}. Borrowed model folders are unchanged. Other profiles are not merged or deleted. Nekko Agent restarts when the move is done.`, buttons: ['Cancel', ...sources.map(p => `Move ${p}`)], defaultId: 0, cancelId: 0, noLink: true });
        return pick === 0 ? null : pick - 1;
      },
      fail: (title, detail) => dialog.showErrorBox(title, detail),
    });
    if (moved) {
      // A dev launcher owns its app process and stops with it, so it cannot be restarted from here.
      if (app.isPackaged) app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : undefined);
      else dialog.showMessageBoxSync({ type: 'info', title: 'Nekko Agent', message: 'Your data has moved', detail: 'Start Nekko Agent again to use it.', buttons: ['OK'] });
    }
    app.quit();
    return;
  }
  const dataDir = defaultUserDataDir();
  // Earlier names of the app leave their own folders behind. Offer to fold them
  // in on every launch while any remain; the engine is not running yet, so the
  // data folder is quiet.
  offerLegacyCleanup({
    dataDirOverridden: Boolean(brandEnv('DATA_DIR')),
    ask: (message, detail) => {
      const pick = dialog.showMessageBoxSync({ type: 'question', title: 'Nekko Agent', message, detail, buttons: ['Merge and clean up', 'Merge, keep old copies', 'Not now'], defaultId: 0, cancelId: 2, noLink: true });
      return pick === 0 ? 'merge-clean' : pick === 1 ? 'merge-keep' : 'later';
    },
    tell: (title, detail, error) => { dialog.showMessageBoxSync({ type: error ? 'warning' : 'info', title: 'Nekko Agent', message: title, detail, buttons: ['OK'] }); },
  });
  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  // No network card at startup: by default nothing here listens beyond this computer, so Windows
  // only asks once the person turns on something that does (phone relay, LAN API or Model Server).
  if (quitting) return;
  // After the move above: these write into the browser profile (library-thumbs), which must not exist before an older profile moves in.
  registerArtifactPreview((sender) => applicationWindows.has(sender.id));
  const previews = previewPages = registerHtmlPreview((sender) => applicationWindows.has(sender.id));
  registerLibraryThumbnails((sender) => applicationWindows.has(sender.id), previews.served);
  registerSharedFiles((sender) => applicationWindows.has(sender.id));
  // Main's console, teed to `<dataDir>/logs/app.log` (appLog.ts); nekkod serves it as `logs:read('app')`.
  startAppLog(dataDir);
  // The engine runs in its own processes (see engine-process.ts); the window
  // only needs to know where it listens.
  // The bridge also carries what nekkod asks of the window shell: the app
  // window's handle for owning its dialogs, dialogs it cannot draw (macOS),
  // and quitting so an update can install.
  const agentBrowser = await startAgentBrowser({ pickFolder: pickFolderDialog, shell: shellBridge(() => app.quit(), () => quitting ? null : engine), guard: (s) => guardSession(s, 'web-tools', readConnections) });
  app.once('will-quit', () => agentBrowser.close());
  // Settings > Browser: the sites the agent's browser is signed in to, and signing out.
  ipcMain.handle(WEB_TASK_SITES_CHANNEL, (e) => { if (!applicationWindows.has(e.sender.id)) throw new Error('untrusted'); return agentBrowser.signedInSites(); });
  ipcMain.handle(WEB_TASK_SIGN_OUT_CHANNEL, (e, site: unknown) => { if (!applicationWindows.has(e.sender.id)) throw new Error('untrusted'); return agentBrowser.signOut(siteArgument(site)); });
  ipcMain.handle(WEB_TASK_STATE_CHANNEL, (e, sessionId: unknown) => { if (!applicationWindows.has(e.sender.id)) throw new Error('untrusted'); return agentBrowser.taskState(sessionArgument(sessionId)); });
  ipcMain.handle(WEB_TASK_CONTROL_CHANNEL, (e, sessionId: unknown, op: unknown) => { if (!applicationWindows.has(e.sender.id)) throw new Error('untrusted'); const asked = controlArguments(sessionId, op); return agentBrowser.taskControl(asked.sessionId, asked.op); });
  engine = new EngineProcess({
    browserBridge: { url: agentBrowser.url, token: agentBrowser.token },
    dataDir,
    app: {
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      userData: app.getPath('userData'),
      version: appVersion,
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
      exePath: process.execPath,
      pid: process.pid,
    },
    // A packaged page is a file:// document: fetch reports its origin as
    // `null`, a WebSocket handshake as `file://`.
    origins: ['null', 'file://', ...(rendererUrl ? [new URL(rendererUrl).origin] : [])],
    mainDir: __dirname,
    // Opt-in crash reports: the engine exiting on its own, once, by its exit
    // code. The windows no longer report each call it cut short.
    // Every window is told too, so one can offer to send a report (crashHelp.ts).
    // The report carries the exit code only; the last error goes to the
    // windows, where it is shown in a note the person reads before sending.
    onRecovered: (crash) => {
      void engine?.call(IpcChannels.telemetryCapture, 'error', { source: 'engine-exit', message: `EngineExit: nekkod exited (${crash.exit})`, stack: '' }).catch(() => {});
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IpcEvents.engineRecovered, crash);
    },
    // An older build on a data folder a newer one has moved on: say so and quit, never an empty app.
    onNewerLayout: (reason) => { void dialog.showMessageBox({ type: 'warning', title: 'Nekko Agent', message: reason, buttons: ['Quit'], noLink: true }).finally(() => app.quit()); },
  });
  engine.start();
  // Plugin frames load their files through the engine, which serves only an active plugin's own (#4333).
  const engineForMods = engine;
  handleModProtocol((channel, ...args) => engineForMods.call(channel, ...args));
  nameAppToPlayers(session.defaultSession);
  guardPermissions(session.defaultSession, (contents, url) => applicationWindows.has(contents.id) && isRendererUrl(url));
  // The Model Server Monitor's feed (`nekko-agent monitor`, the tray's "Open
  // Model Server Monitor", `npm run dev`): written only while a monitor
  // watches. npm run dev hands it its own folder; otherwise <dataDir>/monitor.
  const monitorDir = process.env.NEKKO_MONITOR_DIR || join(dataDir, 'monitor');
  const monitorFeed = startMonitorFeed({
    dir: monitorDir,
    engine,
    app,
    windows: BrowserWindow.getAllWindows(),
    info: { version: appVersion, pid: process.pid, startedAt: Date.now() - process.uptime() * 1000, packaged: app.isPackaged, dataDir, renderer: rendererUrl },
    quitting: () => quitting,
    showWindow: showWindowOverOthers,
    devLaunch: Boolean(process.env.NEKKO_DEV_OWNER),
  });
  app.once('will-quit', () => monitorFeed.stop());
  // Opt-in usage reports (dropped while reports are off): the app opened.
  void engine.call(IpcChannels.telemetryCapture, 'app_opened', {}).catch(() => {});
  const nekkod = engine;
  foreground = createForegroundGuard({
    ask: () => nekkod.running ? nekkod.call<{ quiet?: unknown }>('activity:fullscreen') : Promise.resolve(null),
    ownFocus: () => BrowserWindow.getFocusedWindow() != null,
  });
  nativeNotifications = createNativeNotificationPoster({
    isSupported: () => Notification.isSupported(),
    create: options => new Notification(options),
    ...(process.platform === 'win32' ? { windowsToast: { icon: toastIconFile() } } : {}),
  }, url => { showWindowOverOthers(); deliverLink(url); }, resolveWindowIcon());
  stopNotifications = startMainNotifications(engine, holdNotices(foreground, nativeNotifications.post), undefined, () => {
    const focused = BrowserWindow.getFocusedWindow();
    const owned = focused && applicationWindows.has(focused.webContents.id) ? focused : null;
    const id = owned?.webContents.id;
    return notificationWindowContext(owned, id != null ? notificationSessions.get(id) ?? null : null, id != null ? notificationViews.get(id) ?? null : null);
  }, deliverLink);
  // A billing notice that first appeared (see billingNotifications.ts). The words come from the kind, never from the page.
  const postHeld = holdNotices(foreground, nativeNotifications.post);
  ipcMain.on(BILLING_NOTICE_CHANNEL, (event, kind: unknown, id: unknown) => {
    if (!trustedNotificationReporter(applicationWindows.has(event.sender.id), event.senderFrame, event.sender.mainFrame)) return;
    const text = billingNotificationFor(kind);
    if (!text || typeof id !== 'string' || id.length === 0 || id.length > 80) return;
    postHeld({ sessionId: `billing:${id}`, kind: 'billing-notice', ...text, link: BILLING_NOTIFICATION_LINK });
  });
  ipcMain.on(NOTIFICATION_VISIBILITY_CHANNEL, (event, report: unknown) => {
    if (!trustedNotificationReporter(applicationWindows.has(event.sender.id), event.senderFrame, event.sender.mainFrame)) return;
    notificationSessions.set(event.sender.id, visibleNotificationSession(report));
    notificationViews.set(event.sender.id, visibleNotificationView(report));
  });
  ipcMain.on(DEEP_LINKS_READY_CHANNEL, (event) => {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    if (!win || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame) return;
    linksReady = true;
    flushPendingLink(win);
  });
  registerIpc(engine, (sender) => applicationWindows.has(sender.id));
  registerWebAuthnCeremony();
  setWindowStateDir(dataDir);
  void applyShellLanguage(pickLanguage(savedLanguage(dataDir), app.getPreferredSystemLanguages()));
  ipcMain.on(LANGUAGE_CHANNEL, (event, lang: unknown, pack: unknown) => {
    // A code main doesn't know is a plugin's language: its words come with it.
    const known = supportedLanguage(lang) ?? (typeof lang === 'string' && /^[a-z]{2,3}$/.test(lang) && pack ? lang : undefined);
    if (known && trustedNotificationReporter(applicationWindows.has(event.sender.id), event.senderFrame, event.sender.mainFrame)) void applyShellLanguage(known, packWords(pack));
  });
  registerTitleBarOverlaySync();
  // A link that launched the app is already on this process's command line
  // (Windows/Linux); park it so the first load replays it.
  const launchLink = linkFromArgv(process.argv);
  pendingLink = isWindowLink(launchLink) ? null : launchLink;
  createWindow();
  // After the window: a click that launched the app is replayed here at once.
  if (process.platform === 'win32') Notification.handleActivation(details => nativeNotifications?.activated(details.arguments));
  registerDisplayWindows(dataDir);
  // Always-on dictation never keeps listening behind a locked screen or through sleep.
  const stopVoice = () => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IpcEvents.voiceLockStop); };
  powerMonitor.on('lock-screen', stopVoice);
  powerMonitor.on('suspend', stopVoice);
  const iconPath = resolveWindowIcon();
  if (iconPath) {
    desktopTray = createDesktopTray({
      iconPath,
      engine,
      showUi: showWindow,
      newChat: () => deliverLink('nekko-agent://chat/new'),
      feedback: () => deliverLink('nekko-agent://feedback?from=tray'),
      openMonitor: () => {
        try { openMonitorTerminal({ packaged: app.isPackaged, exePath: process.execPath, resourcesPath: app.isPackaged ? process.resourcesPath : undefined, appPath: app.getAppPath(), feedDir: monitorDir }); }
        catch (e) { dialog.showErrorBox('Nekko Agent', e instanceof Error ? e.message : tx('Could not open the Model Server Monitor.')); }
      },
      serviceStarted: () => { for (const win of BrowserWindow.getAllWindows()) win.webContents.reload(); },
      quit: () => app.quit(),
      onError: message => dialog.showErrorBox('Nekko Agent', message),
    });
    const service = engine;
    trayCompanion = createTrayCompanion({
      tray: desktopTray.tray,
      // A stopped service must not prevent hiding or shutting down the UI.
      settings: async () => service.running
        ? service.call<AppSettings>(IpcChannels.settingsGet)
        : JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8')) as AppSettings,
      update: patch => service.call(IpcChannels.settingsUpdate, patch),
      serviceRunning: () => service.running,
      quit: () => app.quit(),
      onError: message => dialog.showErrorBox('Nekko Agent', message),
    });
    memoryWatch = createMemoryWatch({ tray: desktopTray.tray, engine: service, quiet: async () => (await foreground?.quiet()) === true, onError: message => dialog.showErrorBox('Nekko Agent', message) });
  }

  app.on('activate', () => {
    showWindow();
  });
});

app.on('window-all-closed', () => {
  // The engine (and the API server in it) deliberately survives this: on macOS
  // the app is still running with no window open, and a CLI or MCP client
  // pointed at it should not lose its connection because someone closed the
  // last window. Quitting takes it down, below.
  if (process.platform !== 'darwin' && !desktopTray) app.quit();
});

// Quitting waits for the engine to shut down cleanly (it marks the CLI link as
// not serving and stops model servers it started), then quits for real.
app.on('before-quit', (event) => {
  quitting = true;
  displayWindows?.dispose();
  trayCompanion?.dispose();
  memoryWatch?.dispose();
  stopNotifications?.();
  stopNotifications = undefined;
  foreground?.dispose();
  nativeNotifications?.dispose();
  if (engineStopped || !engine) { desktopTray?.dispose(); desktopTray = null; return; }
  event.preventDefault();
  const stopping = engine;
  engine = null;
  // Opt-in usage reports: how long the app ran. The engine sends it at once;
  // quitting waits two seconds at most for that.
  const closed = stopping.call(IpcChannels.telemetryCapture, 'app_closed', { running_seconds: Math.round(process.uptime()) }).catch(() => {});
  const reported = Promise.race([closed, new Promise((r) => setTimeout(r, 2000))]);
  void reported.then(() => stopping.stop()).finally(() => {
    engineStopped = true;
    // Not from inside this handler: with no daemon running, stop() is already
    // settled and this runs as a microtask of the same emit. Electron then sets
    // its quitting flag from the nested quit and clears it again when the outer
    // one sees this preventDefault, so the windows close but the app never
    // quits (macOS keeps it running with no window).
    setImmediate(() => app.quit());
  });
});
