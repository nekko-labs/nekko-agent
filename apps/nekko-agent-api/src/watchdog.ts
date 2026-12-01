// The liveness watchdog (README "Liveness"). Fly's health check only takes a
// failing machine out of routing; it never restarts it, and the restart policy
// (`on-failure`) fires only when the process exits. A process that is alive but
// wedged (GC thrash near the heap cap, a blocked event loop) therefore stayed up
// and answered nothing until someone restarted it by hand (2026-11-30).
//
// So a worker thread asks the API's own /healthz on a timer, the same question
// Fly asks. After `misses` failed probes in a row it kills the process with
// SIGKILL, and Fly's restart policy starts it again. The worker has its own
// event loop, so it keeps running while the main thread is stuck, and it writes
// its last words straight to stderr because console output from a worker goes
// through the main thread.

import { writeSync } from "node:fs";
import { Worker } from "node:worker_threads";

export interface WatchdogOptions {
  /** One probe: resolves true when the API answered in time. */
  probe: () => Promise<boolean>;
  /** Called once, after `misses` failed probes in a row. */
  kill: (reason: string) => void;
  intervalMs: number;
  /** No probe before this, so a slow start isn't mistaken for a hang. */
  graceMs: number;
  misses: number;
  /** For tests: the timer. */
  sleep?: (ms: number) => Promise<void>;
  /** For tests: stop after this many probes. */
  maxProbes?: number;
}

export const WATCHDOG_DEFAULTS = { intervalMs: 15_000, timeoutMs: 10_000, graceMs: 60_000, misses: 4 };

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Probe until `misses` failures in a row, then kill. Returns how many probes ran. */
export async function runWatchdog(o: WatchdogOptions): Promise<number> {
  const sleep = o.sleep ?? wait;
  let failed = 0;
  let probes = 0;
  await sleep(o.graceMs);
  while (o.maxProbes === undefined || probes < o.maxProbes) {
    probes++;
    const ok = await o.probe().catch(() => false);
    failed = ok ? 0 : failed + 1;
    if (failed >= o.misses) {
      o.kill(`/healthz failed ${failed} times in a row`);
      return probes;
    }
    await sleep(o.intervalMs);
  }
  return probes;
}

/** A probe of `url` that counts only a 2xx within `timeoutMs`. */
export function httpProbe(url: string, timeoutMs: number): () => Promise<boolean> {
  return async () => {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    await res.arrayBuffer();
    return res.ok;
  };
}

/** Kill this process so Fly's restart policy starts it again. */
export function killProcess(reason: string): void {
  writeSync(2, `watchdog: ${reason}; killing the process so Fly restarts it\n`);
  process.kill(process.pid, "SIGKILL");
}

/**
 * Start the watchdog in a worker thread, probing `http://127.0.0.1:<port>/healthz`.
 * Off when NEKKO_WATCHDOG=0. The worker is unref'd: it never keeps the process alive.
 */
export function startWatchdog(port: number, env: NodeJS.ProcessEnv = process.env): Worker | undefined {
  if (env.NEKKO_WATCHDOG === "0") return undefined;
  const worker = new Worker(new URL("./watchdog-worker.js", import.meta.url), {
    workerData: { url: `http://127.0.0.1:${port}/healthz`, ...WATCHDOG_DEFAULTS },
  });
  worker.unref();
  worker.on("error", (e) => console.error("watchdog stopped", e));
  return worker;
}
