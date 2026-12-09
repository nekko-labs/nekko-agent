// The Model Server Monitor, live in a terminal: draws the screen (screen.mjs)
// from the monitor feed (feed.mjs) several times a second, and answers keys.
//
// Two modes share it:
//   attach  `nekko-agent monitor`, and the tray's "Open Model Server Monitor":
//           watches a running app; q closes the monitor, the app keeps going.
//   dev     `npm run dev` (apps/desktop/scripts/dev-launch.mjs): the launcher
//           owns the app, so q stops it, r restarts it and u pulls and
//           restarts; the launcher adds its own and its children's lines.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { renderScreen, DEFAULT_SETTINGS, SETTINGS, canReopen, keysFor } from './screen.mjs';
import { openFeed, KEEP_LINES } from './feed.mjs';
import { STALE_MS, TICK_MS } from './status.mjs';

// ?1007: the wheel sends arrow keys on this screen, so it scrolls the log. Without
// it iTerm2 scrolls its own scrollback and the box slides away (Windows Terminal
// already does this by default). Text selection still works.
const ENTER_SCREEN = '\x1b[?1049h\x1b[?1007h\x1b[?25l\x1b[2J';
const LEAVE_SCREEN = '\x1b[?25h\x1b[?1007l\x1b[?1049l';

function loadSettings(file) {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { return { ...DEFAULT_SETTINGS }; }
}
function saveSettings(file, settings) {
  try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(settings, null, 2)); } catch { /* a preference, not worth failing over */ }
}

/**
 * Split raw terminal input into keys: one printable character, or one escape sequence.
 * @param {string} data
 * @returns {string[]}
 */
export function splitKeys(data) {
  const keys = [];
  for (let i = 0; i < data.length;) {
    if (data[i] === '\x1b' && data[i + 1] === '[') {
      let j = i + 2;
      while (j < data.length && !/[A-Za-z~]/.test(data[j])) j++;
      keys.push(data.slice(i, j + 1));
      i = j + 1;
    } else if (data[i] === '\x1b' && data[i + 1] === 'O' && i + 2 < data.length) {
      keys.push(data.slice(i, i + 3));
      i += 3;
    } else { keys.push(data[i]); i++; }
  }
  return keys;
}

const KEY = { up: ['\x1b[A', '\x1bOA', 'k'], down: ['\x1b[B', '\x1bOB', 'j'], pageUp: ['\x1b[5~'], pageDown: ['\x1b[6~'], end: ['\x1b[F', '\x1b[4~', '\x1bOF', 'G'], home: ['\x1b[H', '\x1b[1~', '\x1bOH'] };
const is = (k, name) => KEY[name].includes(k);

/**
 * Start the monitor. Returns a handle the dev launcher uses to add lines and
 * show a stop in progress; `close()` gives the terminal back.
 * @param {{
 *   dir: string,
 *   mode: 'dev' | 'attach',
 *   settingsFile: string,
 *   out?: NodeJS.WriteStream,
 *   input?: NodeJS.ReadStream,
 *   color?: boolean,
 *   onStop?: () => void,
 *   onRestart?: () => void,
 *   onUpdate?: () => void,
 *   onClose?: () => void,
 * }} opts
 */
export function startMonitor(opts) {
  const out = opts.out ?? process.stdout;
  const input = opts.input ?? process.stdin;
  const feed = openFeed(opts.dir);
  const color = opts.color ?? (!process.env.NO_COLOR && !!out.isTTY);
  const startedAt = Date.now();
  /** @type {(import('./screen.mjs').LogEntry & { local?: boolean })[]} */
  let logs = [];
  let status = null;
  let settings = loadSettings(opts.settingsFile);
  /** @type {{ kind: 'settings' | 'unload', index: number } | null} */
  let overlay = null;
  let notice = null;
  let noticeUntil = 0;
  let scroll = 0;
  let stoppingSince = null;
  let frame = 0;
  let tick = 0;
  let previous = [];
  let open = true;

  const write = (s) => { try { out.write(s); } catch { /* the terminal went away */ } };
  const say = (text, ms = 4000) => { notice = text; noticeUntil = Date.now() + ms; };

  const add = (entry) => {
    logs.push(entry);
    if (logs.length > KEEP_LINES) logs = logs.slice(logs.length - KEEP_LINES);
    // Holding a place while scrolled back: new lines push the view, not the reader.
    if (scroll) scroll++;
  };

  const view = () => ({
    now: Date.now(), frame, columns: out.columns ?? 80, rows: out.rows ?? 24, color,
    mode: opts.mode, startedAt, stoppingSince, status, logs, settings, overlay,
    notice: notice && Date.now() < noticeUntil ? notice : null, scroll,
  });

  const draw = (full = false) => {
    if (!open) return;
    const lines = renderScreen(view());
    let buf = '';
    for (let i = 0; i < lines.length; i++) {
      if (!full && previous[i] === lines[i]) continue;
      buf += `\x1b[${i + 1};1H${lines[i]}\x1b[K`;
    }
    previous = lines;
    if (buf) write(buf);
  };

  const pull = () => {
    if (tick % 8 === 0) feed.touch();
    if (tick % 4 === 0) status = feed.readStatus() ?? status;
    if (tick % 2 === 0) {
      const { reset, entries } = feed.readNewLogs();
      if (reset) logs = logs.filter((e) => e.local);
      for (const e of entries) add(e);
    }
  };

  write(ENTER_SCREEN);
  feed.touch();
  const timer = setInterval(() => {
    pull();
    tick++;
    const fresh = !!status && Date.now() - status.at < STALE_MS;
    if (!status || fresh || stoppingSince != null) frame++;
    draw();
  }, TICK_MS);
  const onResize = () => { write('\x1b[2J'); draw(true); };
  out.on?.('resize', onResize);

  const toggle = (index) => {
    const s = SETTINGS[index];
    settings = { ...settings, [s.key]: !settings[s.key] };
    saveSettings(opts.settingsFile, settings);
    if (s.key === 'modelLogs' && settings.modelLogs) say('Local model logs are on: expect a lot of lines.');
  };

  const onKey = (k) => {
    if (k.toLowerCase() === 'o' && canReopen({ now: Date.now(), status, stoppingSince })) {
      try { feed.send({ cmd: 'show-window', pid: status.pid }); }
      catch { say('Could not ask Nekko Agent to reopen.'); }
      return;
    }
    const visibleCount = () => logs.length;
    if (overlay) {
      const count = overlay.kind === 'settings' ? SETTINGS.length : (status?.models?.resident?.length ?? 0);
      if (k === '\x1b' || k === 'q' || (overlay.kind === 'settings' && k === 's') || k === '\x03') { overlay = null; return; }
      if (is(k, 'up')) { overlay = { ...overlay, index: Math.max(0, overlay.index - 1) }; return; }
      if (is(k, 'down')) { overlay = { ...overlay, index: Math.min(Math.max(0, count - 1), overlay.index + 1) }; return; }
      if (overlay.kind === 'settings' && (k === ' ' || k === '\r' || k === 'x')) { toggle(overlay.index); return; }
      if (overlay.kind === 'unload' && (k === '\r' || k === '\n')) {
        const model = status?.models?.resident?.[overlay.index];
        overlay = null;
        if (!model) return;
        try { feed.send({ cmd: 'unload', id: model.id }); say(`Unloading ${model.id}...`); }
        catch { say('Could not ask the app to unload it.'); }
      }
      return;
    }
    const lower = k.toLowerCase();
    if (k === '\x03' || lower === 'q' || (opts.mode === 'dev' && (k === '\r' || k === '\n'))) {
      if (opts.mode === 'dev') opts.onStop?.();
      else { close(); opts.onClose?.(); }
      return;
    }
    if (stoppingSince != null) return;
    if (lower === 'r' && opts.mode === 'dev') { opts.onRestart?.(); return; }
    if (lower === 'u') {
      if (opts.onUpdate) opts.onUpdate();
      else {
        try { feed.send({ cmd: 'update' }); say('Checking for a new version...'); }
        catch { say('Could not ask the app to update.'); }
      }
      return;
    }
    if (lower === 'm') {
      if (!status?.models?.resident?.length) { say('No local model is loaded.'); return; }
      overlay = { kind: 'unload', index: 0 };
      return;
    }
    if (lower === 's') { overlay = { kind: 'settings', index: 0 }; return; }
    const page = Math.max(1, (out.rows ?? 24) - 20);
    if (is(k, 'up')) scroll = Math.min(visibleCount(), scroll + 1);
    else if (is(k, 'down')) scroll = Math.max(0, scroll - 1);
    else if (is(k, 'pageUp')) scroll = Math.min(visibleCount(), scroll + page);
    else if (is(k, 'pageDown')) scroll = Math.max(0, scroll - page);
    else if (is(k, 'end')) scroll = 0;
    else if (is(k, 'home')) scroll = visibleCount();
  };

  const onData = (data) => { for (const k of splitKeys(data.toString())) onKey(k); draw(); };
  if (input.isTTY) { try { input.setRawMode(true); } catch { /* not a console after all */ } }
  input.resume();
  input.on('data', onData);

  draw(true);

  function close() {
    if (!open) return [];
    open = false;
    clearInterval(timer);
    out.off?.('resize', onResize);
    input.off('data', onData);
    if (input.isTTY) { try { input.setRawMode(false); } catch { /* gone */ } }
    input.pause();
    write(LEAVE_SCREEN);
    return logs.filter((e) => e.level === 'error' || e.local || e.tag !== 'model').slice(-15);
  }

  return {
    /** Add a line from the launcher or one of its children. */
    log(tag, text, level = 'info', sub) { add({ at: Date.now(), tag, level, text, sub, local: true }); },
    stopping() { stoppingSince ??= Date.now(); },
    say,
    keys: () => keysFor(view()),
    /** Give the terminal back; returns the last lines worth reprinting. */
    close,
  };
}
