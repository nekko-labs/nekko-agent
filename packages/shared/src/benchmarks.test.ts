import { describe, expect, it } from 'vitest';
import { hardwareClassOf, picksFor, resultsFor } from './benchmarks.js';
import type { BenchFeed } from './benchmarks.js';

// Cross-language test vectors (mirrored in crates/nekko-workspace/src/benchmarks.rs).
const HARDWARE_CLASS_VECTORS: [string, string][] = [
  ['NVIDIA GeForce RTX 5090', 'nvidia-rtx-5090'],
  ['Apple M5 Max', 'apple-m5-max'],
  ['AMD Radeon RX 7900 XTX', 'amd-rx-7900-xtx'],
  ['Intel Arc A770', 'intel-arc-a770'],
];

describe('hardwareClassOf', () => {
  it.each(HARDWARE_CLASS_VECTORS)('%s -> %s', (input, expected) => {
    expect(hardwareClassOf(input)).toBe(expected);
  });

  it('strips GeForce from NVIDIA names', () => {
    expect(hardwareClassOf('NVIDIA GeForce RTX 4090')).toBe('nvidia-rtx-4090');
  });

  it('strips Radeon from AMD names', () => {
    expect(hardwareClassOf('AMD Radeon Pro W7900')).toBe('amd-pro-w7900');
  });

  it('lowercases and hyphenates without stripping Intel Arc', () => {
    expect(hardwareClassOf('Intel Arc B580')).toBe('intel-arc-b580');
  });

  it('trims leading and trailing hyphens', () => {
    // GeForce is the only token: result should not start with a hyphen.
    expect(hardwareClassOf('NVIDIA GeForce')).toBe('nvidia');
  });
});

const MINIMAL_FEED: BenchFeed = {
  schema: 'nekko-bench/results/1',
  generatedAt: '2026-12-03T00:00:00Z',
  models: { 'qwen3.8-27b': { name: 'Qwen3.8-27B', baseRepo: 'Qwen/Qwen3-8B' } },
  combos: {
    'qwen3.8-27b/flyx/dspine': { model: 'qwen3.8-27b', engine: 'flyx', drafter: 'dspine', label: 'flyx + DSpine' },
    'qwen3.8-27b/llama/mtp': { model: 'qwen3.8-27b', engine: 'llama', drafter: 'mtp', label: 'Base + MTP' },
  },
  results: [
    {
      combo: 'qwen3.8-27b/flyx/dspine',
      hardware: { gpu: 'NVIDIA GeForce RTX 5090', class: 'nvidia-rtx-5090', vramGb: 32, os: 'windows' },
      workload: 'website',
      decodeTps: 397.1,
      wallS: 104.9,
      prompts: 3,
      tokens: 41919,
      kjPer10kTokens: 13.6,
      avgWatts: 545.2,
      passed: '3/3',
      run: '20261202T162203Z-website-dspine-qwen3.8-27b',
      date: '2026-12-03',
    },
  ],
  picks: [
    {
      model: 'qwen3.8-27b',
      hardwareClass: 'nvidia-rtx-5090',
      recommended: 'qwen3.8-27b/flyx/dspine',
      fastest: 'qwen3.8-27b/flyx/dspine',
      reliable: 'qwen3.8-27b/llama/mtp',
    },
    {
      model: '*',
      hardwareClass: 'nvidia-rtx-50',
      recommended: 'flyx',
      fastest: 'flyx',
      reliable: 'llama',
    },
    {
      model: '*',
      hardwareClass: 'nvidia-rtx',
      recommended: 'flyx',
      fastest: 'flyx',
      reliable: 'llama',
    },
  ],
};

describe('picksFor', () => {
  it('returns model-specific pick on exact class match', () => {
    const p = picksFor(MINIMAL_FEED, 'qwen3.8-27b', 'nvidia-rtx-5090');
    expect(p?.recommended).toBe('qwen3.8-27b/flyx/dspine');
  });

  it('longest-prefix wins within model picks', () => {
    // No model-specific pick for 'nvidia-rtx-5080', but the '*' picks have
    // both 'nvidia-rtx-50' (len 12) and 'nvidia-rtx' (len 10): expect 'nvidia-rtx-50'.
    const p = picksFor(MINIMAL_FEED, 'qwen3.8-27b', 'nvidia-rtx-5080');
    // No model-specific match -> falls through to wildcard.
    expect(p?.hardwareClass).toBe('nvidia-rtx-50');
  });

  it('wildcard pick returned when no model-specific pick matches', () => {
    const p = picksFor(MINIMAL_FEED, 'unknown-model', 'nvidia-rtx-5090');
    // No model-specific picks -> '*' picks only; 'nvidia-rtx-5090' is prefixed by 'nvidia-rtx-50' (longest)
    expect(p?.recommended).toBe('flyx');
  });

  it('returns null when nothing matches', () => {
    expect(picksFor(MINIMAL_FEED, 'unknown-model', 'amd-rx-7900')).toBeNull();
  });
});

describe('resultsFor', () => {
  it('returns exact-class results', () => {
    const r = resultsFor(MINIMAL_FEED, 'qwen3.8-27b/flyx/dspine', 'nvidia-rtx-5090');
    expect(r).toHaveLength(1);
    expect(r[0].decodeTps).toBe(397.1);
  });

  it('returns empty array when no results exist for combo', () => {
    const r = resultsFor(MINIMAL_FEED, 'qwen3.8-27b/basalt/pack', 'nvidia-rtx-5090');
    expect(r).toHaveLength(0);
  });

  it('longest-prefix fallback when exact class is missing', () => {
    // The result's class is 'nvidia-rtx-5090'. Querying with 'nvidia-rtx-5090-ultra'
    // should still find it via prefix.
    const r = resultsFor(MINIMAL_FEED, 'qwen3.8-27b/flyx/dspine', 'nvidia-rtx-5090-ultra');
    expect(r).toHaveLength(1);
  });

  it('no fallback across unrelated classes', () => {
    const r = resultsFor(MINIMAL_FEED, 'qwen3.8-27b/flyx/dspine', 'apple-m5-max');
    expect(r).toHaveLength(0);
  });
});
