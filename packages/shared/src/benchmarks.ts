/**
 * Shared types and helpers for the nekko-bench feed (issue #3989).
 *
 * The feed is published at
 * https://raw.githubusercontent.com/nekko-labs/nekko-bench/main/results/index.json
 * and cached by the daemon under <data>/benchmarks.json. The app reads it
 * through the `bench:results` channel.
 */

export const BENCH_SCHEMA = 'nekko-bench/results/1';
export const BENCH_URL =
  'https://raw.githubusercontent.com/nekko-labs/nekko-bench/main/results/index.json';

/** Model metadata in the feed. */
export interface BenchModel {
  name: string;
  baseRepo: string;
  weights?: string;
}

/**
 * One run configuration: a base model run on a specific engine + drafter
 * combination. The combo id is `<model>/<engine>/<drafter>`.
 */
export interface BenchCombo {
  model: string;
  engine: string;
  engineVersion?: string;
  drafter: string;
  label: string;
  summary?: string;
  risks?: string[];
}

/** A single measured result row. */
export interface BenchResult {
  combo: string;
  hardware: {
    gpu: string;
    class: string;
    vramGb?: number;
    os?: string;
  };
  workload: 'website' | 'chat' | 'code-edit' | 'agents';
  decodeTps: number | null;
  wallS?: number;
  prompts?: number;
  tokens?: number;
  kjPer10kTokens?: number;
  avgWatts?: number;
  passed?: string;
  run?: string;
  date?: string;
}

/**
 * A pick entry. When `model` is `"*"` the recommended/fastest/reliable fields
 * hold engine ids (`flyx`, `llama`, `basalt`, `mlx`); otherwise they hold
 * combo ids. `hardwareClass` is a prefix matched against the machine class;
 * the longest prefix wins.
 */
export interface BenchPick {
  model: string;
  hardwareClass: string;
  recommended?: string;
  fastest?: string;
  reliable?: string;
  why?: { recommended?: string; reliable?: string };
}

/** The full feed document (`schema: "nekko-bench/results/1"`). */
export interface BenchFeed {
  schema: string;
  generatedAt: string;
  commit?: string;
  models: Record<string, BenchModel>;
  combos: Record<string, BenchCombo>;
  results: BenchResult[];
  picks: BenchPick[];
}

/** What `bench:results` returns. */
export interface BenchResultsResponse {
  source: 'live' | 'cached' | 'bundled';
  fetchedAt?: number;
  feed: BenchFeed;
  hardwareClass: string;
  /**
   * By a measured GPU's name (`hardware.gpu`): this machine's memory bandwidth
   * over that GPU's, to scale a figure measured there to this machine. Only
   * GPUs other than this one's class, and only where the hardware table knows
   * both (2026-12-05).
   */
  speedScale?: Record<string, number>;
  /**
   * What a model's weights may take on this machine's GPU beside a typical
   * reply's context. Another GPU's figures are not scaled for a way whose
   * downloads are bigger: a model that does not fit runs split with system
   * RAM, which bandwidth alone does not predict (2026-12-05).
   */
  gpuRoomBytes?: number;
}

/**
 * Convert a GPU display name to the lowercase slug used as a hardware class.
 *
 * "NVIDIA GeForce RTX 5090" -> "nvidia-rtx-5090"
 * "Apple M5 Max"            -> "apple-m5-max"
 *
 * Marketing qualifiers ("GeForce", "Radeon") are stripped; everything else is
 * lowercased and hyphenated.
 */
export function hardwareClassOf(gpuName: string): string {
  const STRIP = /\b(geforce|radeon)\b/gi;
  return gpuName
    .toLowerCase()
    .replace(STRIP, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Find the best picks entry for a model on this hardware class.
 *
 * Model-specific picks (model === modelKey) are tried first, then wildcard
 * picks (model === "*"). Within each group, the longest prefix match wins.
 * Returns null when nothing matches.
 */
export function picksFor(
  feed: BenchFeed,
  modelKey: string,
  hardwareClass: string
): BenchPick | null {
  const best = (candidates: BenchPick[]): BenchPick | null => {
    let winner: BenchPick | null = null;
    let longest = -1;
    for (const p of candidates) {
      if (!hardwareClass.startsWith(p.hardwareClass)) continue;
      if (p.hardwareClass.length > longest) {
        longest = p.hardwareClass.length;
        winner = p;
      }
    }
    return winner;
  };
  return (
    best(feed.picks.filter((p) => p.model === modelKey)) ??
    best(feed.picks.filter((p) => p.model === '*'))
  );
}

/**
 * Find measured results for a combo on this hardware class.
 *
 * Returns exact-class matches first. When none exist, falls back to the
 * closest prefix class so the UI can show approximate numbers, clearly
 * labelled with the hardware they were measured on.
 */
export function resultsFor(
  feed: BenchFeed,
  comboId: string,
  hardwareClass: string
): BenchResult[] {
  const all = feed.results.filter((r) => r.combo === comboId);
  const exact = all.filter((r) => r.hardware.class === hardwareClass);
  if (exact.length > 0) return exact;

  // Longest-prefix fallback.
  let best: BenchResult[] = [];
  let longest = -1;
  const classes = [...new Set(all.map((r) => r.hardware.class))];
  for (const cls of classes) {
    if (hardwareClass.startsWith(cls) && cls.length > longest) {
      longest = cls.length;
      best = all.filter((r) => r.hardware.class === cls);
    }
  }
  return best;
}
