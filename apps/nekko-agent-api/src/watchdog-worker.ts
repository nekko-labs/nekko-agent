// The watchdog's thread (watchdog.ts): probes /healthz and kills the process when it stops answering.
import { workerData } from "node:worker_threads";
import { httpProbe, killProcess, runWatchdog } from "./watchdog.js";

const d = workerData as { url: string; intervalMs: number; timeoutMs: number; graceMs: number; misses: number };
await runWatchdog({ probe: httpProbe(d.url, d.timeoutMs), kill: killProcess, intervalMs: d.intervalMs, graceMs: d.graceMs, misses: d.misses });
