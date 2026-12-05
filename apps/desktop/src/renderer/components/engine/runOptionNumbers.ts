import type { BenchFeed, BenchResult, RunOption } from '@nekko-agent/shared';
import { picksFor, resultsFor } from '@nekko-agent/shared';

/** One comparable example for a way to run: the website workload, same run for every figure. */
export interface Measured {
  /** Decode speed, tokens a second. */
  tps: number;
  /** Wall time for one website (the run's wall time over its prompts). */
  perSiteS?: number;
  /** Average GPU power draw. */
  watts?: number;
  /** The GPU it was measured on. */
  gpu: string;
  /** False when it was measured on another GPU than this machine's. */
  exact: boolean;
  /**
   * Set when `tps` and `perSiteS` were scaled from that GPU to this one by
   * memory bandwidth: this machine's over the measured one's. The power figure
   * is dropped then, since it was another card's.
   */
  scale?: number;
  /** The measured speed before scaling. */
  measuredTps?: number;
}

function toMeasured(r: BenchResult, exact: boolean, scale?: number): Measured | null {
  if (r.decodeTps == null) return null;
  const perSiteS = r.wallS != null && r.prompts ? r.wallS / r.prompts : undefined;
  if (!exact && scale != null && scale > 0) {
    return { tps: r.decodeTps * scale, perSiteS: perSiteS != null ? perSiteS / scale : undefined, gpu: r.hardware.gpu, exact, scale, measuredTps: r.decodeTps };
  }
  return { tps: r.decodeTps, perSiteS, watts: r.avgWatts, gpu: r.hardware.gpu, exact };
}

/**
 * The website-workload figures for a combo on this machine, or on the nearest
 * measured GPU (flagged `exact: false`) when this one was not measured. With
 * `speedScale` (`bench:results`, by the measured GPU's name) another GPU's
 * figures are scaled to this one; without it they are that GPU's as measured.
 */
export function measuredFor(feed: BenchFeed, comboId: string, hardwareClass: string, speedScale?: Record<string, number>): Measured | null {
  const web = (rows: BenchResult[]) => rows.find((r) => r.workload === 'website');
  const mine = web(resultsFor(feed, comboId, hardwareClass));
  if (mine) return toMeasured(mine, true);
  const other = web(feed.results.filter((r) => r.combo === comboId));
  return other ? toMeasured(other, false, speedScale?.[other.hardware.gpu]) : null;
}

/** "~60 tok/s" for a scaled figure, with the run it came from in its reason. */
export function measuredText(m: Measured): { text: string; title?: string } {
  if (m.scale == null) return { text: `${Math.round(m.tps)} tok/s` };
  return {
    text: `~${Math.round(m.tps)} tok/s`,
    title: `Measured on ${m.gpu} at ${Math.round(m.measuredTps ?? 0)} tok/s, then scaled to your GPU by memory bandwidth (${m.scale.toFixed(2)}x). A rough guide: an engine can use a slower card's bandwidth better or worse.`,
  };
}

/** The three picks for a model as combo ids. A `"*"` pick holds engine ids; those resolve to that engine's best combo. */
export function pickedCombos(
  feed: BenchFeed,
  modelKey: string,
  hardwareClass: string,
  options: RunOption[],
): { recommended?: string; fastest?: string; reliable?: string } {
  const pick = picksFor(feed, modelKey, hardwareClass);
  if (!pick) return {};
  const resolve = (p: string | undefined, reliable = false): string | undefined => {
    if (!p) return undefined;
    if (p.includes('/')) return p;
    const ofEngine = options.filter((o) => o.engine === p && o.runnable);
    const speed = (o: RunOption) => measuredFor(feed, o.id, hardwareClass)?.tps ?? -1;
    // The most reliable way on an engine is its own built-in speculation, not its fastest drafter.
    if (reliable) { const mtp = ofEngine.find((o) => o.drafter === 'mtp'); if (mtp) return mtp.id; }
    const best = [...ofEngine].sort((a, b) => speed(b) - speed(a))[0];
    if (best && speed(best) >= 0) return best.id;
    return ofEngine.find((o) => o.drafter === 'mtp')?.id ?? ofEngine[0]?.id;
  };
  return { recommended: resolve(pick.recommended), fastest: resolve(pick.fastest), reliable: resolve(pick.reliable, true) };
}

/** "about 35 s a website, 397 tok/s, 545 W": the same run, the same workload, for every choice. */
export function exampleLine(m: Measured): string {
  const parts = [
    m.perSiteS != null ? `about ${Math.round(m.perSiteS)} s a website` : null,
    `${m.scale != null ? '~' : ''}${Math.round(m.tps)} tok/s`,
    m.watts != null ? `${Math.round(m.watts)} W` : null,
  ];
  return parts.filter(Boolean).join(', ');
}
