import { Worker } from 'node:worker_threads';

/** Runs beside the main thread, so it still runs when that one is stuck. */
const WORKER = `
const { workerData: { beats, checkMs } } = require('node:worker_threads');
let last = -1, stuck = 0;
setInterval(() => {
  const now = Atomics.load(beats, 0);
  stuck = now === last ? stuck + 1 : 0;
  last = now;
  if (stuck < 4) return;
  require('node:fs').writeSync(2, 'watchdog: the relay stopped responding; killing the process so Fly restarts it\\n');
  process.kill(process.pid, 'SIGKILL');
}, checkMs);
`;

/**
 * Kills this process when its event loop has been stuck for about four checks. Fly's health
 * check only stops sending new people to a stuck machine; a computer already connected can't
 * tell and would wait on it for good. A restart closes its socket, and it dials again.
 */
export function startWatchdog(checkMs = 15_000): void {
  const beats = new Int32Array(new SharedArrayBuffer(4));
  setInterval(() => Atomics.add(beats, 0, 1), checkMs / 2).unref();
  const worker = new Worker(WORKER, { eval: true, execArgv: [], workerData: { beats, checkMs } });
  worker.unref();
  worker.on('error', (e) => console.error('watchdog stopped', e));
}
