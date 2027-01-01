import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';
import { IpcChannels, IpcEvents, type AgentEvent, type ApiServerStatus, type EngineStatus, type RemoteStatus, type UpdateInfo } from '@nekko-agent/shared';
import type { EngineEndpoint } from './engine-process.js';
import { redact } from './logRedact.js';

/**
 * The Model Server Monitor's feed: a folder this process fills while a
 * monitor watches it (`nekko-agent monitor`, the tray's "Open Model Server
 * Monitor", or `npm run dev`). The monitor's side, with the same names, is
 * apps/cli/src/monitor/feed.mjs: keep the two in step.
 *
 * Nothing is written while nobody watches: the monitor touches `attached`
 * once a second, and the feed checks its age. No address or token goes in
 * the folder; commands come back as files and this process does the work.
 */
export const MONITOR_FEED = { attached: 'attached', status: 'status.json', log: 'log.ndjson', cmdPrefix: 'cmd-' } as const;
export const ATTACH_FRESH_MS = 5000;
/** Lines kept while nobody watches, written out when a monitor attaches. */
const RING = 400;
/** Past this the log file starts again from the ring (the monitor resets). */
const LOG_MAX_BYTES = 2 * 1024 * 1024;
/** An engine slower than this to say what the agents are doing counts as not answering for that beat. */
const ACTIVITY_WAIT_MS = 800;

export type FeedLevel = 'info' | 'warn' | 'error';
export interface FeedEntry { at: number; tag: string; level: FeedLevel; text: string; sub?: string }

export interface FeedEngine {
  readonly running: boolean;
  endpoint(): Promise<EngineEndpoint>;
  call<T>(channel: string, ...args: unknown[]): Promise<T>;
  callWithin<T>(timeoutMs: number, channel: string, ...args: unknown[]): Promise<T>;
}

type DevWindow = { on(event: 'unresponsive' | 'responsive' | 'closed', handler: () => void): unknown };
type WebContentsLike = {
  on(event: 'console-message', handler: (...args: any[]) => void): unknown;
  on(event: 'render-process-gone', handler: (e: unknown, details: { reason: string; exitCode?: number }) => void): unknown;
  on(event: 'preload-error', handler: (e: unknown, path: string, error: Error) => void): unknown;
  on(event: 'did-fail-load', handler: (e: unknown, code: number, description: string, url: string, isMainFrame: boolean) => void): unknown;
  getURL?(): string;
};
type AppEvents = {
  on(event: 'browser-window-created', handler: (e: unknown, win: DevWindow) => void): unknown;
  on(event: 'web-contents-created', handler: (e: unknown, contents: WebContentsLike) => void): unknown;
};

export interface MonitorFeedOptions {
  dir: string;
  engine: FeedEngine;
  app: AppEvents;
  windows: Iterable<DevWindow>;
  info: { version: string; pid: number; startedAt: number; packaged: boolean; dataDir: string; renderer?: string };
  quitting(): boolean;
  showWindow(): void;
  /** Under `npm run dev`, which reads this process's console itself: don't relay it twice. */
  devLaunch: boolean;
  now?: () => number;
}

/** Where a console line came from, by its own prefix: `engine: ...`, `nekkod: ...`, `[name] ...`. */
export function tagConsoleLine(text: string, level: FeedLevel): { tag: string; text: string; level: FeedLevel } {
  const t = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  let m = /^(engine|nekkod):\s*(.*)$/.exec(t);
  if (m) return { tag: 'engine', text: m[2], level: errorish(m[2]) ? 'error' : level };
  m = /^\[([\w.:-]{1,24})\]\s*(.*)$/.exec(t);
  if (m) return { tag: m[1].toLowerCase(), text: m[2], level: errorish(m[2]) ? 'error' : level };
  return { tag: 'app', text: t, level: level === 'info' && errorish(t) ? 'error' : level };
}

/** A line that reports something going wrong. */
export function errorish(text: string): boolean {
  return (/\b(error|exception|panic(ked)?|fatal|failed|crash(ed)?)\b/i.test(text) || /\b[A-Z]\w*(Error|Exception)\b/.test(text) || /\bexited \((?!0\))/.test(text)) && !/\b0 errors?\b|\bno errors?\b/i.test(text);
}

/**
 * The lines of a ring buffer (newest last) that were not there last time:
 * the longest tail of `before` that `after` starts with is what was seen.
 */
export function newLines(before: string[], after: string[]): string[] {
  if (!before.length) return after;
  for (let k = Math.min(before.length, after.length); k > 0; k--) {
    let same = true;
    for (let i = 0; i < k; i++) if (before[before.length - k + i] !== after[i]) { same = false; break; }
    if (same) return after.slice(k);
  }
  return after;
}

/** The model a llama.cpp-style router line is about, when it names one in brackets or quotes. */
function modelOf(line: string, ids: string[]): string | undefined {
  return ids.find((id) => line.includes(id));
}

/** Plain words for the agent events a monitor shows; streaming text is never one. */
export function describeAgentEvent(event: AgentEvent, started: boolean): { text: string; level: FeedLevel } | null {
  switch (event.type) {
    case 'done': return { text: 'finished its turn', level: 'info' };
    case 'error': return { text: `stopped with an error: ${event.message}`, level: 'error' };
    case 'tool_approval_required': return { text: `is waiting on your approval: ${event.call.name}${event.reason ? ` (${event.reason})` : ''}`, level: 'warn' };
    case 'question': return { text: 'asked you a question', level: 'warn' };
    case 'secret_request': return { text: 'asked you for a secret', level: 'warn' };
    case 'tool_call': return { text: `uses ${event.call.name}`, level: 'info' };
    case 'image_status': return { text: event.stage === 'loading' ? 'is loading the image model' : 'is making a picture', level: 'info' };
    case 'text': case 'reasoning': case 'usage': case 'call_usage': case 'tool_result': return started ? null : { text: 'started a turn', level: 'info' };
    default: return started ? null : { text: 'started a turn', level: 'info' };
  }
}

/**
 * Start the feed. Cheap while nobody watches: one `stat` a second and a small
 * ring of recent lines. Returns a stop function.
 */
export function startMonitorFeed(opts: MonitorFeedOptions): { stop: () => void; push: (tag: string, text: string, level?: FeedLevel, sub?: string) => void; dir: string } {
  const { dir, engine } = opts;
  const now = opts.now ?? Date.now;
  const paths = {
    attached: join(dir, MONITOR_FEED.attached),
    status: join(dir, MONITOR_FEED.status),
    log: join(dir, MONITOR_FEED.log),
  };
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* the monitor makes it too */ }

  let ring: FeedEntry[] = [];
  let pending: FeedEntry[] = [];
  let attached = false;
  let logBytes = 0;
  let stopped = false;

  const push = (tag: string, text: string, level: FeedLevel = 'info', sub?: string) => {
    if (stopped) return;
    for (const line of redact(text).split('\n')) {
      if (!line.trim()) continue;
      const entry: FeedEntry = { at: now(), tag, level, text: line, ...(sub ? { sub } : {}) };
      ring.push(entry);
      if (attached) pending.push(entry);
    }
    if (ring.length > RING) ring = ring.slice(ring.length - RING);
  };

  const writeLog = (entries: FeedEntry[], fresh: boolean) => {
    const text = entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
    try {
      if (fresh || logBytes + text.length > LOG_MAX_BYTES) {
        // Starting over: the monitor sees the file shrink and drops what it had.
        const all = fresh ? text : ring.map((e) => JSON.stringify(e)).join('\n') + '\n';
        writeFileSync(paths.log, all, { mode: 0o600 });
        logBytes = Buffer.byteLength(all);
      } else if (text) {
        appendFileSync(paths.log, text, { mode: 0o600 });
        logBytes += Buffer.byteLength(text);
      }
    } catch { /* the monitor will try again */ }
  };

  // ---- Main's console (only outside npm run dev, which reads it directly).
  const restoreConsole: (() => void)[] = [];
  if (!opts.devLaunch) {
    for (const [method, level] of [['log', 'info'], ['info', 'info'], ['warn', 'warn'], ['error', 'error']] as const) {
      const original = console[method];
      console[method] = (...args: unknown[]) => {
        original.apply(console, args);
        try {
          for (const line of format(...args).split('\n')) {
            const tagged = tagConsoleLine(line, level);
            push(tagged.tag, tagged.text, tagged.level);
          }
        } catch { /* never let the monitor break logging */ }
      };
      restoreConsole.push(() => { console[method] = original; });
    }
  }

  // ---- Electron app errors: a window's console errors, crashes and failed loads.
  const watchContents = (wc: WebContentsLike) => {
    wc.on('console-message', (...args: any[]) => {
      // Electron 35+: one event object; older: (event, level, message, line, sourceId).
      const first = args[0] ?? {};
      const level = typeof first.level === 'string' ? first.level : args[1] === 3 ? 'error' : args[1] === 2 ? 'warning' : 'info';
      const message = typeof first.message === 'string' ? first.message : String(args[2] ?? '');
      if (level !== 'error') return;
      const source = first.sourceId ?? args[4];
      const line = first.lineNumber ?? args[3];
      push('electron', `${message}${source ? ` (${String(source).split('/').pop()}${line ? `:${line}` : ''})` : ''}`, 'error');
    });
    wc.on('render-process-gone', (_e, d) => push('electron', `a window's renderer is gone (${d.reason}${d.exitCode != null ? `, exit ${d.exitCode}` : ''})`, 'error'));
    wc.on('preload-error', (_e, path, error) => push('electron', `preload ${path.split(/[\\/]/).pop()} failed: ${error?.message ?? error}`, 'error'));
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => { if (isMainFrame && code !== -3) push('electron', `could not load ${url}: ${description} (${code})`, 'error'); });
  };
  opts.app.on('web-contents-created', (_e, contents) => watchContents(contents));

  // ---- Windows that stopped responding (the heartbeat says so).
  const frozen = new Set<DevWindow>();
  const watchWindow = (win: DevWindow) => {
    win.on('unresponsive', () => { frozen.add(win); push('electron', 'a window is not responding', 'warn'); });
    win.on('responsive', () => frozen.delete(win));
    win.on('closed', () => frozen.delete(win));
  };
  for (const win of opts.windows) watchWindow(win);
  opts.app.on('browser-window-created', (_e, win) => watchWindow(win));

  // ---- What the engine says, polled only while a monitor watches.
  let engineStatus: EngineStatus | null = null;
  let api: ApiServerStatus | null = null;
  let remote: RemoteStatus | null = null;
  let update: UpdateInfo | null = null;
  let activity: { building: number; verifying: number; input: number } | null = null;
  let lastRouterLog: string[] = [];
  const modelLogs = new Map<string, string[]>();
  let tick = 0;

  const safe = async <T>(p: Promise<T>): Promise<T | null> => { try { return await p; } catch { return null; } };

  /** One of each slow read at a time, never awaited by the beat: a slow GPU probe must not look like a frozen app. */
  const inFlight = new Set<string>();
  const once = (key: string, job: () => Promise<unknown>) => {
    if (inFlight.has(key)) return;
    inFlight.add(key);
    void job().finally(() => inFlight.delete(key));
  };

  const poll = async () => {
    if (!engine.running) { activity = null; return; }
    const loading = (engineStatus?.loading?.length ?? 0) > 0;
    // engine:status probes the GPU: every 3 s, or every second while a model loads.
    if (tick % 3 === 0 || loading) once('engine', async () => { const s = await safe(engine.call<EngineStatus>(IpcChannels.engineStatus)); if (s) { engineStatus = s; readRouterLog(s); } });
    if (tick % 3 === 1) once('api', async () => { api = await safe(engine.call<ApiServerStatus>(IpcChannels.apiServerStatus)); });
    if (tick % 5 === 2) once('remote', async () => { remote = await safe(engine.call<RemoteStatus>(IpcChannels.remoteStatus)); });
    if (tick % 3 === 2) once('update', async () => { const u = await safe(engine.call<UpdateInfo>(IpcChannels.updateState)); if (u) update = u; });
    if (tick % 2 === 0) once('modelLogs', readModelLogs);
    // What the agents are doing is the heartbeat's point: wait for it, briefly.
    // An engine slower than this counts as not answering for that beat.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), ACTIVITY_WAIT_MS); });
    activity = await Promise.race([safe(engine.call<typeof activity>(IpcChannels.chatActivity)), late]);
    clearTimeout(timer);
  };

  const readRouterLog = (s: EngineStatus) => {
    const lines = Array.isArray(s.log) ? s.log : [];
    const ids = [...(s.resident ?? []).map((r) => r.id), ...(s.loading ?? []).map((l) => l.id)];
    for (const line of newLines(lastRouterLog, lines)) push('model', line, errorish(line) ? 'error' : 'info', modelOf(line, ids) ?? 'server');
    lastRouterLog = lines;
  };

  /** Each model process's own output (llama.cpp and friends), as its sub-log. */
  const readModelLogs = async () => {
    const children = await safe(engine.call<Array<{ modelId?: string; model_id?: string }>>('infer:list'));
    if (!Array.isArray(children)) return;
    const live = new Set<string>();
    await Promise.all(children.map(async (c) => {
      const id = c.modelId ?? c.model_id;
      if (!id) return;
      live.add(id);
      const lines = await safe(engine.call<string[]>('infer:log', id));
      if (!Array.isArray(lines)) return;
      for (const line of newLines(modelLogs.get(id) ?? [], lines)) push('model', line, errorish(line) ? 'error' : 'info', id);
      modelLogs.set(id, lines);
    }));
    for (const id of [...modelLogs.keys()]) if (!live.has(id)) modelLogs.delete(id);
  };

  const status = () => {
    const s = engineStatus;
    const devices = remote?.devices ?? [];
    const connectedIds = new Set(remote?.connected ?? []);
    return {
      at: now(),
      pid: opts.info.pid,
      version: opts.info.version,
      startedAt: opts.info.startedAt,
      packaged: opts.info.packaged,
      dataDir: opts.info.dataDir,
      ...(opts.info.renderer ? { renderer: opts.info.renderer } : {}),
      quitting: opts.quitting(),
      unresponsive: frozen.size,
      activity: engine.running ? activity : null,
      api: api ? { url: api.clientUrl, enabled: api.settings?.enabled, running: api.running, error: api.error, clients: api.clients, requests: api.requests } : null,
      models: s ? {
        running: s.running,
        url: s.running && s.port ? `http://127.0.0.1:${s.port}/v1` : undefined,
        resident: (s.resident ?? []).map((r) => ({ id: r.id, sizeBytes: r.sizeBytes, vramBytes: r.vramBytes, loadedOn: r.loadedOn, startedAt: r.startedAt })),
        loading: (s.loading ?? []).map((l) => ({ id: l.id, phase: l.phase, progress: l.progress, startedAt: l.startedAt })),
      } : null,
      connected: {
        phones: [...connectedIds].map((id) => ({ id, name: devices.find((d) => d.id === id)?.name ?? undefined })),
        apiClients: api?.clients ?? 0,
        relayOnline: remote?.online,
      },
      update: update ? { state: update.state, version: update.version, percent: update.percent, message: (update as { message?: string }).message } : null,
    };
  };

  const writeStatus = () => {
    try {
      const tmp = `${paths.status}.tmp`;
      writeFileSync(tmp, JSON.stringify(status()), { mode: 0o600 });
      renameSync(tmp, paths.status);
    } catch { /* next second */ }
  };

  // ---- Agents: the summary events of every chat (a turn's start, its waits, its end).
  let socket: WebSocket | null = null;
  const sessions = new Map<string, { tag: string; title?: string }>();
  const inTurn = new Set<string>();
  const agentOf = async (sessionId: string) => {
    const known = sessions.get(sessionId);
    if (known) return known;
    const s = await safe(engine.call<{ title?: string; providerId?: string; modelId?: string } | null>(IpcChannels.sessionGet, sessionId, { pictures: 'refs' }));
    const who = { tag: (s?.providerId || 'agent').toLowerCase(), title: s?.title };
    sessions.set(sessionId, who);
    if (sessions.size > 200) sessions.delete(sessions.keys().next().value!);
    return who;
  };
  const onAgentEvent = async (event: AgentEvent) => {
    if (event.type === 'text' || event.type === 'reasoning' || event.type === 'usage' || event.type === 'call_usage') { if (inTurn.has(event.sessionId)) return; }
    const said = describeAgentEvent(event, inTurn.has(event.sessionId));
    if (event.type === 'done' || event.type === 'error') inTurn.delete(event.sessionId);
    else inTurn.add(event.sessionId);
    if (!said) return;
    const who = await agentOf(event.sessionId);
    push(who.tag, `${who.title ? `"${who.title.slice(0, 60)}" ` : ''}${said.text}`, said.level);
  };
  const connectAgents = async () => {
    if (socket || !engine.running) return;
    try {
      const endpoint = await engine.endpoint();
      if (!attached || stopped) return;
      const ws = new WebSocket(`${endpoint.url.replace(/^http/, 'ws')}/api/ws?sessions=&token=${encodeURIComponent(endpoint.token)}`);
      socket = ws;
      ws.onclose = () => { if (socket === ws) socket = null; };
      ws.onerror = () => { if (socket === ws) socket = null; };
      ws.onmessage = ({ data }) => {
        try {
          const frame = JSON.parse(String(data));
          if (frame.channel === IpcEvents.agentEvent && frame.payload && typeof frame.payload.sessionId === 'string') void onAgentEvent(frame.payload as AgentEvent);
        } catch { /* not ours */ }
      };
    } catch { socket = null; }
  };
  const disconnectAgents = () => { const ws = socket; socket = null; ws?.close(); inTurn.clear(); };

  // ---- Commands from the monitor.
  let updating = false;
  const runUpdate = async () => {
    if (updating) return;
    if (!opts.info.packaged) {
      push('update', opts.devLaunch
        ? 'This copy runs from source: press u in the npm run dev terminal to pull and restart.'
        : 'This copy runs from source: git pull, then start it again.', 'warn');
      return;
    }
    updating = true;
    try {
      push('update', 'Checking for a new version...');
      const checked = await engine.callWithin<UpdateInfo>(60_000, IpcChannels.updateCheck);
      update = checked;
      if (checked.state === 'none') { push('update', `Nekko Agent ${opts.info.version} is the latest version.`, 'info'); return; }
      if (checked.state !== 'available' && checked.state !== 'downloaded') { push('update', (checked as { message?: string }).message || `Could not check (${checked.state}).`, 'error'); return; }
      if (checked.state === 'available') {
        push('update', `Downloading ${checked.version ?? 'the new version'}...`);
        const downloaded = await engine.callWithin<UpdateInfo>(30 * 60_000, IpcChannels.updateDownload);
        update = downloaded;
        if (downloaded.state !== 'downloaded') { push('update', (downloaded as { message?: string }).message || 'The download did not finish.', 'error'); return; }
      }
      push('update', 'Installing: Nekko Agent restarts with the new version. Open the monitor again from the tray.');
      await engine.callWithin(60_000, IpcChannels.updateInstall);
    } catch (e) {
      push('update', `The update failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { updating = false; }
  };

  const runCommands = () => {
    let names: string[] = [];
    try { names = readdirSync(dir).filter((n) => n.startsWith(MONITOR_FEED.cmdPrefix) && n.endsWith('.json')); } catch { return; }
    for (const name of names) {
      const path = join(dir, name);
      let cmd: { cmd?: unknown; id?: unknown; pid?: unknown } | null = null;
      try { cmd = JSON.parse(readFileSync(path, 'utf8')); } catch { /* torn: drop it */ }
      try { rmSync(path, { force: true }); } catch { /* next time */ }
      if (cmd?.cmd === 'unload' && typeof cmd.id === 'string') {
        const id = cmd.id;
        push('monitor', `Unloading ${id}...`);
        void engine.call<{ ok?: boolean; message?: string } | unknown>('engine:unload', id)
          .then((r) => {
            const res = r as { ok?: boolean; message?: string } | null;
            push('monitor', res && res.ok === false ? `Could not unload ${id}: ${res.message ?? 'no reason given'}` : `Unloaded ${id}.`, res && res.ok === false ? 'error' : 'info');
            tick = 0;
          })
          .catch((e) => push('monitor', `Could not unload ${id}: ${e instanceof Error ? e.message : String(e)}`, 'error'));
      } else if (cmd?.cmd === 'update') void runUpdate();
      else if (cmd?.cmd === 'show-window' && cmd.pid === opts.info.pid && !opts.quitting()) opts.showWindow();
    }
  };

  // ---- The beat.
  const isAttached = () => {
    try { return now() - statSync(paths.attached).mtimeMs < ATTACH_FRESH_MS; } catch { return false; }
  };
  let busy = false;
  const beat = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const watching = isAttached();
      if (watching && !attached) {
        attached = true;
        pending = [];
        writeLog(ring, true);
        lastRouterLog = [];
        tick = 0;
        void connectAgents();
      } else if (!watching && attached) {
        attached = false;
        pending = [];
        disconnectAgents();
      }
      if (!attached) return;
      runCommands();
      if (!socket) void connectAgents();
      await poll();
      tick++;
      writeStatus();
      if (pending.length) { const batch = pending; pending = []; writeLog(batch, false); }
    } catch { /* the monitor is a nicety; never disturb the app over it */ }
    finally { busy = false; }
  };
  void beat();
  const timer = setInterval(() => void beat(), 1000);
  timer.unref?.();

  return {
    dir,
    push,
    stop: () => {
      // One last heartbeat so the monitor sees the app quit, not freeze.
      if (attached) { try { writeFileSync(paths.status, JSON.stringify({ ...status(), quitting: true })); } catch { /* gone */ } }
      stopped = true;
      clearInterval(timer);
      disconnectAgents();
      for (const restore of restoreConsole) restore();
    },
  };
}
