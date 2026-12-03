import { describe, expect, it } from 'vitest';
import type { BenchFeed, BenchResult, RunOption } from '@nekko-agent/shared';
import { exampleLine, measuredFor, pickedCombos } from './runOptionNumbers.js';

const row = (combo: string, tps: number, wallS: number, watts: number, cls = 'rtx-5090'): BenchResult => ({
  combo, workload: 'website', decodeTps: tps, wallS, prompts: 3, avgWatts: watts,
  hardware: { gpu: 'NVIDIA GeForce RTX 5090', class: cls },
});
const feed: BenchFeed = {
  schema: 'nekko-bench/results/1', generatedAt: '', models: {}, combos: {},
  results: [row('qwen3.8-27b/flyx/dspine', 397.1, 104.9, 545.2), row('qwen3.8-27b/llama/mtp', 182.2, 219, 424.8)],
  picks: [
    { model: 'qwen3.8-27b', hardwareClass: 'nvidia-rtx-50', recommended: 'qwen3.8-27b/flyx/dspine', fastest: 'qwen3.8-27b/flyx/dspine', reliable: 'qwen3.8-27b/llama/mtp' },
    { model: '*', hardwareClass: 'nvidia-rtx', recommended: 'flyx', fastest: 'flyx', reliable: 'llama' },
  ],
};
const opt = (engine: RunOption['engine'], drafter: RunOption['drafter']): RunOption => ({
  id: `qwen3.8-27b/${engine}/${drafter}`, model: 'qwen3.8-27b', engine, drafter, label: '', runnable: true,
  base: { repo: 'r', sizeBytes: 1 },
});
const options = [opt('llama', 'mtp'), opt('flyx', 'dspine'), opt('flyx', 'mtp')];

describe('run option numbers', () => {
  it('reads the website figures for the machine, with the vendor prefix dropped', () => {
    const m = measuredFor(feed, 'qwen3.8-27b/flyx/dspine', 'nvidia-rtx-5090')!;
    expect(m.exact).toBe(true);
    expect(exampleLine(m)).toBe('about 35 s a website, 397 tok/s, 545 W');
    expect(exampleLine(measuredFor(feed, 'qwen3.8-27b/llama/mtp', 'nvidia-rtx-5090')!)).toBe('about 73 s a website, 182 tok/s, 425 W');
  });

  it('falls back to the measured GPU and says it is not this one', () => {
    const m = measuredFor(feed, 'qwen3.8-27b/flyx/dspine', 'nvidia-rtx-4080')!;
    expect(m.exact).toBe(false);
    expect(m.gpu).toBe('NVIDIA GeForce RTX 5090');
  });

  it('uses combo picks for a measured class and resolves engine picks elsewhere', () => {
    expect(pickedCombos(feed, 'qwen3.8-27b', 'nvidia-rtx-5090', options).recommended).toBe('qwen3.8-27b/flyx/dspine');
    const other = pickedCombos(feed, 'qwen3.8-27b', 'nvidia-rtx-4080', options);
    expect(other).toEqual({ recommended: 'qwen3.8-27b/flyx/dspine', fastest: 'qwen3.8-27b/flyx/dspine', reliable: 'qwen3.8-27b/llama/mtp' });
  });
});
