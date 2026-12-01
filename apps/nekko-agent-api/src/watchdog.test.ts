import { describe, expect, it } from "vitest";
import { runWatchdog } from "./watchdog.js";

const noSleep = async () => {};
const probes = (answers: boolean[]) => {
  let i = 0;
  return async () => answers[i++] ?? true;
};

describe("runWatchdog", () => {
  it("kills after the set number of failed probes in a row", async () => {
    const kills: string[] = [];
    const ran = await runWatchdog({ probe: probes([true, false, false, false, false]), kill: (r) => kills.push(r), intervalMs: 1, graceMs: 1, misses: 4, sleep: noSleep });
    expect(ran).toBe(5);
    expect(kills).toEqual(["/healthz failed 4 times in a row"]);
  });

  it("a good answer resets the count", async () => {
    const kills: string[] = [];
    await runWatchdog({ probe: probes([false, false, false, true, false, false, false]), kill: (r) => kills.push(r), intervalMs: 1, graceMs: 1, misses: 4, sleep: noSleep, maxProbes: 7 });
    expect(kills).toEqual([]);
  });

  it("counts a probe that throws (a timeout) as a miss", async () => {
    const kills: string[] = [];
    await runWatchdog({ probe: () => Promise.reject(new Error("timeout")), kill: (r) => kills.push(r), intervalMs: 1, graceMs: 1, misses: 2, sleep: noSleep });
    expect(kills).toHaveLength(1);
  });

  it("waits out the grace period before the first probe", async () => {
    const slept: number[] = [];
    await runWatchdog({ probe: async () => true, kill: () => {}, intervalMs: 5, graceMs: 60, misses: 4, sleep: async (ms) => { slept.push(ms); }, maxProbes: 1 });
    expect(slept[0]).toBe(60);
  });
});
