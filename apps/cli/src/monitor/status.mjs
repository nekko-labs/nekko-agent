// The one-line status the monitor keeps in its header: what the agents are
// doing (Building n, Verifying n, Idle), a stop in progress, or that the app
// has gone quiet. The app's main process writes a heartbeat once a second
// (status.json in the monitor feed, apps/desktop/src/main/monitorFeed.ts); the
// indicator moves only while those keep coming, so a frozen app shows as a
// still indicator and a warning rather than a cheerful spinner.
//
// Plain JavaScript with no dependencies: `npm run dev` imports it straight
// from source (apps/desktop/scripts/dev-launch.mjs), and the CLI bundles it.

/** A heartbeat older than this means the app's main process has stopped answering. */
export const STALE_MS = 3000;
/** How often the screen is drawn (and the indicator steps). */
export const TICK_MS = 120;

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const SNORE = ['z  ', 'zz ', 'zzz'];

// Nekko on one line: paws up either side, round white eyes, a plum nose.
// Each pose is [left eye, right eye].
const EYES = {
  ahead: ['●', '●'],
  left: ['◐', '◐'],
  right: ['◑', '◑'],
  shut: ['-', '-'],
  peek: ['-', '●'],
  drowsy: ['◒', '◒'],
  worried: ['•', '●'],
};
// While agents work the eyes look around, one step per frame: ahead most of
// the time, a glance left, a glance right, a blink. 64 frames is about 8s.
const WATCH = [
  ...Array(22).fill('ahead'), 'shut',
  ...Array(9).fill('ahead'), ...Array(10).fill('left'),
  ...Array(4).fill('ahead'), ...Array(10).fill('right'),
  ...Array(8).fill('ahead'),
];
const watching = (frame) => WATCH[frame % WATCH.length];
// Asleep while idle, opening one eye for a moment every ~12s.
const dozing = (frame) => (frame % 96 >= 88 && frame % 96 < 94 ? 'peek' : 'shut');

/** The cat as coloured segments, with a trailing space. */
const cat = (pose, c) => {
  const [l, r] = EYES[pose];
  return [['m(', c.accent], [l, c.eye], ['.', c.nose], [r, c.eye], [')m ', c.accent]];
};

const id = (s) => s;
export const plain = { dim: id, accent: id, eye: id, nose: id, ok: id, warn: id, bad: id, key: id, info: id, bold: id };
export const ansi = {
  dim: (s) => `\x1b[2m${s}\x1b[22m`,
  // Nekko plum, as the terminal can show it: the ASCII art and the box.
  accent: (s) => `\x1b[38;5;141m${s}\x1b[39m`,
  eye: (s) => `\x1b[97m${s}\x1b[39m`,
  nose: (s) => `\x1b[38;5;132m${s}\x1b[39m`,
  ok: (s) => `\x1b[32m${s}\x1b[39m`,
  warn: (s) => `\x1b[33m${s}\x1b[39m`,
  bad: (s) => `\x1b[31m${s}\x1b[39m`,
  key: (s) => `\x1b[1m${s}\x1b[22m`,
  // Petrol: information.
  info: (s) => `\x1b[38;5;74m${s}\x1b[39m`,
  bold: (s) => `\x1b[1m${s}\x1b[22m`,
};

const secs = (ms) => `${Math.max(0, Math.floor(ms / 1000))}s`;

/**
 * @typedef {{ at: number, quitting?: boolean, activity?: { building: number, verifying: number, input?: number } | null, unresponsive?: number }} Heartbeat
 * @typedef {[string, (t: string) => string][]} Segments
 */

/**
 * What the cat and its words say right now, as coloured segments.
 * @param {{ now: number, startedAt: number, frame: number, report?: Heartbeat | null, stoppingSince?: number | null, color?: boolean, starting?: string }} s
 * @returns {Segments}
 */
export function statusSegments(s) {
  const c = s.color ? ansi : plain;
  const spin = SPINNER[s.frame % SPINNER.length];
  const report = s.report ?? null;
  const fresh = !!report && s.now - report.at < STALE_MS;
  /** @type {Segments} */
  let main;
  if (s.stoppingSince != null || (fresh && report.quitting)) {
    const since = s.stoppingSince ?? report.at;
    main = [[`${spin} `, c.warn], ...cat('drowsy', c), [`Stopping cleanly... ${secs(s.now - since)}`, id]];
  } else if (!report) {
    main = [[`${spin} `, c.dim], ...cat(watching(s.frame), c), [`${s.starting ?? 'Starting Nekko Agent...'} ${secs(s.now - s.startedAt)}`, id]];
  } else if (!fresh && report.quitting) {
    // Its last heartbeat said it was quitting: it stopped, it did not freeze.
    main = [['○ ', c.dim], ...cat('shut', c), ['Nekko Agent has stopped', c.dim]];
  } else if (!fresh) {
    // Still eyes: frames stop with the heartbeat, so nothing here moves anyway.
    main = [['! ', c.bad], ...cat('worried', c), [`No word from the app for ${secs(s.now - report.at)}: it may be frozen`, c.bad]];
  } else if (!report.activity) {
    main = [[`${spin} `, c.warn], ...cat('worried', c), ['The engine is not answering', c.warn]];
  } else {
    const { building = 0, verifying = 0, input = 0 } = report.activity;
    const parts = [];
    if (building) parts.push(`Building ${building}`);
    if (verifying) parts.push(`Verifying ${verifying}`);
    if (input) parts.push(`${input} waiting on you`);
    main = parts.length
      ? [[`${spin} `, c.ok], ...cat(watching(s.frame), c), [parts.join(' · '), id]]
      : [[`${SNORE[Math.floor(s.frame / 8) % SNORE.length]} `, c.dim], ...cat(dozing(s.frame), c), ['Idle', c.dim]];
  }
  if (fresh && report.unresponsive) main.push([` · ${report.unresponsive === 1 ? 'a window is' : `${report.unresponsive} windows are`} not responding`, c.warn]);
  return main;
}

/** Characters a string takes on screen, ignoring colour codes and OSC 8 links. */
export const visibleLength = (text) => [...text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\]8;[^\x1b\x07]*(?:\x1b\\|\x07)/g, '')].length;

/**
 * Join segments into one line cut to `width` characters, colouring what is left.
 * @param {Segments} segs
 * @param {number} width
 */
export function fitSegments(segs, width) {
  let room = width;
  let out = '';
  for (const [text, paint] of segs) {
    if (room <= 0) break;
    const chars = [...text];
    const kept = chars.slice(0, room).join('');
    room -= Math.min(chars.length, room);
    out += paint(kept);
  }
  return out;
}

/**
 * The status as one line, with the keys at its right end, fitted to `columns`.
 * @param {{ now: number, startedAt: number, frame: number, report?: Heartbeat | null, stoppingSince?: number | null, columns?: number, color?: boolean }} s
 */
export function statusLine(s) {
  const c = s.color ? ansi : plain;
  const columns = Math.max(20, s.columns ?? 80);
  const main = statusSegments(s);
  const fresh = !!s.report && s.now - s.report.at < STALE_MS;
  const hint = s.stoppingSince != null ? [['q', ' again to force']] : fresh && s.report?.quitting ? [] : [['q', ' stop · '], ['r', ' restart']];
  const width = (segs) => segs.reduce((n, [t]) => n + [...t].length, 0);
  const hintSegs = hint.flatMap(([k, rest]) => [[k, c.key], [rest, c.dim]]);
  const gap = columns - 1 - width(main) - width(hintSegs);
  const segs = gap >= 2 ? [...main, [' '.repeat(gap), id], ...hintSegs] : main;
  return ' ' + fitSegments(segs, columns - 1);
}
