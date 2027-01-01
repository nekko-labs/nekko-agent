// The Model Server Monitor's screen, drawn from one view of the state: the
// Nekko art, a box in Nekko plum that stays put at the top (what is running,
// since when, where, who is connected, the cat, the local models), and the live
// logs scrolling under it. Pure: it returns the lines, the caller writes them.

import { ansi, plain, fitSegments, statusSegments, STALE_MS, visibleLength } from './status.mjs';

export const ART = [
  '   /\\_/\\    _   _      _    _             _                    _   ',
  '  ( o.o )  | \\ | | ___| | _| | _____     / \\   __ _  ___ _ __ | |_ ',
  '   > ^ <   |  \\| |/ _ \\ |/ / |/ / _ \\   / _ \\ / _` |/ _ \\ \'_ \\| __|',
  '  /|   |\\  | |\\  |  __/   <|   < (_) | / ___ \\ (_| |  __/ | | | |_ ',
  ' (_|___|_) |_| \\_|\\___|_|\\_\\_|\\_\\___/ /_/   \\_\\__, |\\___|_| |_|\\__|',
  '                                                |___/              ',
];

/** The settings menu, in order. `depth` 1 is a sub-option of the line above. */
export const SETTINGS = [
  { key: 'logs', label: 'Show logs', depth: 0 },
  { key: 'modelLogs', label: 'Local model logs', depth: 1, caution: 'caution: a lot of noisy logs' },
  { key: 'errors', label: 'Error logs', depth: 1 },
  { key: 'electronErrors', label: 'Electron app errors', depth: 1 },
];

export const DEFAULT_SETTINGS = { logs: true, modelLogs: false, errors: true, electronErrors: true };

const LOAD_BAR = 16;
// Use the existing desktop protocol. The terminal opens it like a link from
// another app; the label is not a command, and no feed data enters the URL.
const reopenLink = (s) => `\x1b]8;;nekko-agent://open\x1b\\${s}\x1b]8;;\x1b\\`;

/** A live main process can restore or recreate its window without a restart. */
export function canReopen(view) {
  return !!view.status?.pid && !view.status.quitting && view.now - view.status.at < STALE_MS
    && view.stoppingSince == null;
}

/** A stable colour per tag, so each agent and source keeps its own. */
const TAG_COLOURS = [74, 141, 109, 180, 150, 175, 116, 223];
const FIXED_TAGS = { error: 'bad', update: 'ok', nekko: 'accent', vite: 'dim', engine: 'info', model: 'dim' };
function tagPaint(tag, c, color) {
  if (!color) return (s) => s;
  if (FIXED_TAGS[tag]) return c[FIXED_TAGS[tag]];
  let h = 0;
  for (const ch of tag) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const code = TAG_COLOURS[h % TAG_COLOURS.length];
  return (s) => `\x1b[38;5;${code}m${s}\x1b[39m`;
}

const pad2 = (n) => String(n).padStart(2, '0');
export const clock = (at) => { const d = new Date(at); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };

/** "2h 13m", "4m", "12s". */
export function ago(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const gb = (bytes) => (bytes ? `${(bytes / 1e9).toFixed(1)} GB` : '');

/** `███████░░░░ 62%` */
export function loadBar(progress, width = LOAD_BAR) {
  if (typeof progress !== 'number' || !Number.isFinite(progress)) return '░'.repeat(width) + ' ...';
  const p = Math.max(0, Math.min(1, progress > 1 ? progress / 100 : progress));
  const full = Math.round(p * width);
  return '█'.repeat(full) + '░'.repeat(width - full) + ` ${Math.round(p * 100)}%`;
}

/**
 * Whether a log entry shows in the main log under the current settings.
 * Model output never goes there unless "Local model logs" is on: it has its
 * own one-line sub-log under each model's row instead.
 */
export function shows(entry, settings) {
  if (!settings.logs) return entry.level === 'error' && settings.errors && entry.tag !== 'electron';
  if (entry.tag === 'model') return settings.modelLogs;
  if (entry.tag === 'electron') return settings.electronErrors;
  if (entry.level === 'error') return settings.errors;
  return true;
}

/**
 * @typedef {{ at: number, tag: string, level?: 'info' | 'warn' | 'error', text: string, sub?: string }} LogEntry
 * @typedef {{ id: string, sizeBytes?: number, vramBytes?: number, loadedOn?: string, startedAt?: number }} Resident
 * @typedef {{ id: string, phase?: string, progress?: number, startedAt?: number }} Loading
 * @typedef {{
 *   at: number, pid?: number, version?: string, startedAt?: number, packaged?: boolean,
 *   quitting?: boolean, unresponsive?: number,
 *   activity?: { building: number, verifying: number, input?: number } | null,
 *   api?: { url?: string, enabled?: boolean, running?: boolean, error?: string, clients?: number, requests?: number } | null,
 *   models?: { running: boolean, url?: string, resident: Resident[], loading: Loading[] } | null,
 *   connected?: { phones: { id: string, name?: string }[], apiClients: number, relayOnline?: boolean } | null,
 *   update?: { state: string, version?: string, percent?: number, message?: string } | null,
 *   renderer?: string, dataDir?: string,
 * }} FeedStatus
 * @typedef {{
 *   now: number, frame: number, columns: number, rows: number, color?: boolean,
 *   mode: 'dev' | 'attach', startedAt: number, stoppingSince?: number | null,
 *   status: FeedStatus | null, logs: LogEntry[], settings: typeof DEFAULT_SETTINGS,
 *   overlay?: { kind: 'settings' | 'unload', index: number } | null,
 *   notice?: string | null, scroll?: number, keys?: [string, string][],
 * }} View
 */

/** The keys the box lists, by mode. */
export function keysFor(view) {
  if (view.keys) return view.keys;
  const models = view.status?.models?.resident?.length ? [['m', 'unload a model']] : [];
  return view.mode === 'dev'
    ? [['q', 'stop'], ['r', 'restart'], ['u', 'update'], ...models, ['s', 'settings'], ['↑↓', 'scroll']]
    : [['q', 'close'], ['u', 'update'], ...models, ['s', 'settings'], ['↑↓', 'scroll']];
}

/**
 * The whole screen, exactly `rows` lines, none wider than `columns`.
 * @param {View} view
 * @returns {string[]}
 */
export function renderScreen(view) {
  const c = view.color ? ansi : plain;
  const columns = Math.max(40, view.columns);
  const rows = Math.max(10, view.rows);
  // "│ " + text + " │", one short of the width: writing the last column wraps in some terminals.
  const inner = columns - 5;
  const st = view.status;
  const fresh = !!st && view.now - st.at < STALE_MS;
  const out = [];

  // Art first, when there is room for it and the logs.
  if (rows >= 34) for (const line of ART) out.push(c.accent(fitSegments([[line, (s) => s]], columns - 1)));

  /** @type {string[]} box content lines (already coloured, fitted to inner) */
  const box = [];
  const fit = (segs) => fitSegments(segs, inner);
  const row = (label, segs) => box.push(fit([[label.padEnd(11), c.dim], ...segs]));

  // Running since, or still starting.
  if (st?.startedAt) {
    const pid = st.pid ? ` (pid ${st.pid})` : '';
    box.push(fit([[fresh ? '● ' : '○ ', fresh ? c.ok : c.warn], [`Nekko Agent${st.version ? ` ${st.version}` : ''} is running since ${clock(st.startedAt)}`, c.bold], [` · ${ago(view.now - st.startedAt)}${pid}`, c.dim]]));
  } else {
    box.push(fit([['○ ', c.dim], [starting(view), c.bold]]));
  }
  // The cat: what the agents are doing.
  box.push(fit(statusSegments({ now: view.now, startedAt: view.startedAt, frame: view.frame, report: st, stoppingSince: view.stoppingSince, color: view.color, starting: starting(view) })));
  if (canReopen(view)) {
    box.push(fit([['Reopen Nekko Agent', (s) => reopenLink(c.accent(s))], ['  (press ', c.dim], ['o', c.key], [')', c.dim]]));
  }
  box.push('');

  if (st) {
    const api = st.api;
    if (api) {
      row('API', api.enabled === false
        ? [[api.url ?? '', c.dim], [' (off: switch it on in Settings > Connectors and tools)', c.dim]]
        : api.running === false
          ? [[api.url ?? '', c.dim], [` (not running${api.error ? `: ${api.error}` : ''})`, c.warn]]
          : [[api.url ?? '', (s) => s], [` · ${api.clients ?? 0} connected · ${api.requests ?? 0} requests`, c.dim]]);
    }
    const m = st.models;
    if (m) row('Models', m.running ? [[m.url ?? 'running', (s) => s], [` · ${m.resident.length} loaded`, c.dim]] : [['model server stopped', c.dim]]);
    if (st.renderer) row('Renderer', [[st.renderer, (s) => s], [' (hot reload)', c.dim]]);
    if (st.dataDir) row('Data', [[st.dataDir, (s) => s]]);
    row('Connected', connectedSegments(st.connected, c));
    if (st.update && st.update.state && !['idle', 'none'].includes(st.update.state)) row('Update', updateSegments(st.update, c));

    // A row per local model: loaded, or loading with a bar, and its latest log line.
    const loading = m?.loading ?? [];
    const resident = m?.resident ?? [];
    if (loading.length || resident.length) box.push('');
    const lastModelLine = latestModelLines(view.logs);
    for (const l of loading) {
      box.push(fit([['◌ ', c.warn], [l.id.padEnd(28), (s) => s], [l.phase === 'queued' ? 'queued' : 'loading ', c.warn], [l.phase === 'queued' ? '' : loadBar(l.progress), c.accent]]));
      const sub = lastModelLine.get(l.id);
      if (sub) box.push(fit([['  └ ', c.dim], [sub, c.dim]]));
    }
    for (const r of resident) {
      const where = r.loadedOn ? r.loadedOn.toUpperCase() : '';
      const size = gb(r.vramBytes || r.sizeBytes);
      box.push(fit([['● ', c.ok], [r.id.padEnd(28), (s) => s], [[where, size, r.startedAt ? `loaded ${ago(view.now - r.startedAt)} ago` : 'loaded'].filter(Boolean).join(' · '), c.dim]]));
      const sub = lastModelLine.get(r.id);
      if (sub) box.push(fit([['  └ ', c.dim], [sub, c.dim]]));
    }
  }

  box.push('');
  box.push(fit(keysFor(view).flatMap(([k, label], i) => [[i ? ' · ' : '', c.dim], [k, c.key], [` ${label}`, c.dim]])));

  // The box itself.
  const title = ` Nekko Agent${view.mode === 'dev' ? ' · dev build' : ' · Model Server Monitor'} `;
  out.push(c.accent('╭─') + c.accent(c.bold(title)) + c.accent('─'.repeat(Math.max(0, columns - 4 - [...title].length)) + '╮'));
  for (const line of box) out.push(c.accent('│ ') + line + ' '.repeat(Math.max(0, inner - visibleLength(line))) + c.accent(' │'));
  out.push(c.accent('╰' + '─'.repeat(columns - 3) + '╯'));

  // The live logs, in what is left.
  const room = Math.max(1, rows - out.length - (view.notice ? 1 : 0));
  if (view.overlay) out.push(...overlayLines(view, c, columns, room));
  else out.push(...logLines(view, c, columns, room));
  if (view.notice) out.push(fitSegments([[' ' + view.notice, c.info]], columns - 1));
  while (out.length < rows) out.push('');
  return out.slice(0, rows);
}

/** Before the first heartbeat: the launcher is starting the app; a monitor waits for one. */
const starting = (view) => (view.mode === 'dev' ? 'Starting up Nekko Agent...' : 'Waiting for Nekko Agent... (is the app running?)');

function connectedSegments(conn, c) {
  if (!conn) return [['not reported', c.dim]];
  const parts = [];
  const phones = conn.phones ?? [];
  if (phones.length) parts.push(`${phones.length} ${phones.length === 1 ? 'device' : 'devices'} (${phones.map((p) => p.name || p.id.slice(0, 8)).join(', ')})`);
  if (conn.apiClients) parts.push(`${conn.apiClients} API ${conn.apiClients === 1 ? 'client' : 'clients'}`);
  if (!parts.length) return [['nobody right now', c.dim]];
  return [[parts.join(' · '), (s) => s]];
}

function updateSegments(u, c) {
  switch (u.state) {
    case 'checking': return [['checking for a new version...', c.dim]];
    case 'available': return [[`${u.version ?? 'a new version'} is available`, c.ok], [' · press u to install', c.dim]];
    case 'downloading': return [[`downloading ${u.version ?? ''} `, c.ok], [loadBar(u.percent), c.accent]];
    case 'downloaded': return [[`${u.version ?? 'the update'} is ready: installing restarts Nekko Agent`, c.ok]];
    case 'error': return [[u.message || 'the update failed', c.bad]];
    default: return [[u.state, c.dim]];
  }
}

/** The newest line each model wrote, for its one-line sub-log. */
function latestModelLines(logs) {
  const last = new Map();
  for (let i = logs.length - 1; i >= 0 && last.size < 32; i--) {
    const e = logs[i];
    if (e.tag === 'model' && e.sub && !last.has(e.sub)) last.set(e.sub, e.text);
  }
  return last;
}

function logLines(view, c, columns, room) {
  const visible = view.logs.filter((e) => shows(e, view.settings));
  const scroll = Math.max(0, Math.min(view.scroll ?? 0, Math.max(0, visible.length - room)));
  const slice = visible.slice(Math.max(0, visible.length - room - scroll), visible.length - scroll);
  const lines = slice.map((e) => {
    const tag = e.sub ? `${e.tag}:${e.sub}` : e.tag;
    const paint = e.level === 'error' ? c.bad : e.level === 'warn' ? c.warn : (s) => s;
    return fitSegments([[' ' + clock(e.at) + ' ', c.dim], [`[${tag}]`, tagPaint(e.tag, c, view.color)], [' ' + e.text, paint]], columns - 1);
  });
  if (!view.settings.logs && lines.length === 0) lines.push(fitSegments([[' Logs are off: press s to turn them on.', c.dim]], columns - 1));
  if (scroll) lines[0] = fitSegments([[` ↑ ${scroll} newer ${scroll === 1 ? 'line' : 'lines'} below · End to follow`, c.info]], columns - 1);
  while (lines.length < room) lines.unshift('');
  return lines;
}

function overlayLines(view, c, columns, room) {
  const o = view.overlay;
  const lines = [''];
  if (o.kind === 'settings') {
    lines.push(fitSegments([[' Settings', c.bold], ['  ·  ↑↓ choose · Space toggle · Esc close', c.dim]], columns - 1));
    lines.push('');
    lines.push(fitSegments([['   Logs', c.dim]], columns - 1));
    SETTINGS.forEach((s, i) => {
      const on = !!view.settings[s.key];
      const parentOff = s.depth > 0 && !view.settings.logs && s.key !== 'errors';
      const cursor = i === o.index ? c.accent('›') : ' ';
      const box = on ? c.accent('[x]') : '[ ]';
      lines.push(fitSegments([[` ${cursor} ${'    '.repeat(s.depth)}`, (t) => t], [box, (t) => t], [` ${s.label}`, parentOff ? c.dim : (t) => t], [s.caution ? `  (${s.caution})` : '', c.warn]], columns - 1));
    });
  } else {
    const models = view.status?.models?.resident ?? [];
    lines.push(fitSegments([[' Unload a model', c.bold], ['  ·  ↑↓ choose · Enter unload · Esc cancel', c.dim]], columns - 1));
    lines.push('');
    if (!models.length) lines.push(fitSegments([['   No model is loaded.', c.dim]], columns - 1));
    models.forEach((m, i) => {
      const cursor = i === o.index ? c.accent('›') : ' ';
      lines.push(fitSegments([[` ${cursor} `, (t) => t], [m.id, i === o.index ? c.bold : (t) => t], [m.loadedOn ? `  ${m.loadedOn.toUpperCase()}` : '', c.dim], [gb(m.vramBytes || m.sizeBytes) ? `  ${gb(m.vramBytes || m.sizeBytes)}` : '', c.dim]], columns - 1));
    });
  }
  while (lines.length < room) lines.push('');
  return lines.slice(0, room);
}
