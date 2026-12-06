// `nekko-agent monitor`: watch a running Nekko Agent from a terminal. The
// tray's "Open Model Server Monitor" opens a terminal running this file with
// the app's own Electron as Node, so it needs no Node, npm or build step.
//
//   node main.mjs [--feed <dir>]
//
// The feed folder defaults to <data dir>/monitor (NEKKO_MONITOR_DIR wins).

import { openSync } from 'node:fs';
import { homedir } from 'node:os';
import { isatty, ReadStream } from 'node:tty';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMonitor } from './app.mjs';

/** Where the app keeps its data, as @nekko-agent/profile resolves it: NEKKO_DATA_DIR, else ~/.nekko/nekko-agent. */
export function defaultDataDir() {
  return process.env.NEKKO_DATA_DIR || join(homedir(), '.nekko', 'nekko-agent');
}

/** The monitor feed folder: a flag, NEKKO_MONITOR_DIR, else <data dir>/monitor. */
export function feedDir(flag, dataDir = defaultDataDir()) {
  return flag || process.env.NEKKO_MONITOR_DIR || join(dataDir, 'monitor');
}

/** Where the monitor keeps its log toggles, shared by every monitor and npm run dev. */
export function monitorSettingsFile() {
  return join(homedir(), '.nekko', 'monitor.json');
}

/**
 * The keyboard. On Windows the app's Electron, run as Node from a console,
 * gets the console's output but not its input as a terminal (stdin is not a
 * TTY there), so the monitor opens the console's input itself.
 * @returns {{ input: NodeJS.ReadStream, own: boolean } | null}
 */
function keyboard() {
  if (process.stdin.isTTY) return { input: process.stdin, own: false };
  if (process.platform !== 'win32') return null;
  try {
    const fd = openSync('\\\\.\\CONIN$', 'r+');
    if (isatty(fd)) return { input: /** @type {NodeJS.ReadStream} */ (/** @type {unknown} */ (new ReadStream(fd))), own: true };
  } catch { /* no console */ }
  return null;
}

/**
 * Run the monitor until it is closed (q). Resolves with the exit code.
 * @param {{ feed?: string, dataDir?: string }} [opts]
 * @returns {Promise<number>}
 */
export function runMonitor(opts = {}) {
  const keys = process.stdout.isTTY ? keyboard() : null;
  if (!keys) {
    console.error('The monitor needs an interactive terminal. Open it from the Nekko Agent tray menu, or run `nekko-agent monitor` in a terminal window.');
    return Promise.resolve(2);
  }
  if (process.platform === 'win32') process.title = 'Nekko Agent Monitor';
  return new Promise((resolveExit) => {
    const done = (code) => { if (keys.own) keys.input.destroy(); resolveExit(code); };
    const monitor = startMonitor({
      dir: feedDir(opts.feed, opts.dataDir),
      mode: 'attach',
      input: keys.input,
      settingsFile: monitorSettingsFile(),
      onClose: () => done(0),
    });
    const quit = () => { monitor.close(); done(0); };
    process.on('SIGTERM', quit);
    process.on('SIGHUP', quit);
  });
}

// Run directly (the tray, from a source checkout). Bundled into the CLI as
// CommonJS, import.meta.url is not there and this file is only a module.
if (typeof import.meta.url === 'string' && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--feed');
  runMonitor({ feed: at > 0 ? process.argv[at + 1] : undefined }).then((code) => process.exit(code));
}
