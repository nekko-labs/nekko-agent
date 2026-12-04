import { describe, expect, it } from 'vitest';
import type { EngineOption } from '@nekko-agent/shared';
import { fasterEngine, pickableEngines } from './EngineInUseLine.js';
import { waysForEngine } from './RunOptionsSection.js';
import { waysKeyOf } from './ModelsHome.js';

const engine = (id: EngineOption['id'], data: Partial<EngineOption> = {}): EngineOption => ({ id, name: id, detail: '', state: 'usable', ...data });

describe('the engine line above the library', () => {
  it('offers only installed engines a model can be put on, never AirLLM', () => {
    const engines = [engine('flyx'), engine('llama', { installed: true, inUse: true }), engine('airllm', { installed: true }), engine('mlx', { state: 'unsupported', installed: true })];
    expect(pickableEngines(engines).map((e) => e.id)).toEqual(['llama']);
  });

  it('names the fastest engine this machine lacks, unless the one in use is the fastest', () => {
    const lacking = [engine('flyx', { labels: ['fastest'], runtime: 'flyx' }), engine('llama', { installed: true, inUse: true, labels: ['stable'] })];
    expect(fasterEngine(lacking)?.id).toBe('flyx');
    const using = [engine('flyx', { labels: ['fastest'], runtime: 'flyx', installed: true, inUse: true }), engine('llama', { installed: true })];
    expect(fasterEngine(using)).toBeUndefined();
  });
});

describe('ways to run on the engine in use', () => {
  const ways = [
    { id: 'q/llama/none', engine: 'llama', runnable: true, tps: 73 },
    { id: 'q/llama/mtp', engine: 'llama', runnable: true, tps: 182 },
    { id: 'q/flyx/dspine', engine: 'flyx', runnable: true, tps: 397 },
    { id: 'q/flyx/mtp', engine: 'flyx', runnable: true, tps: 319 },
    { id: 'q/basalt/pack', engine: 'basalt', runnable: false, tps: -1 },
  ];
  const speed = (w: { tps: number }) => w.tps;

  it('leads with the engine in use, fastest first, and folds the rest by speed with unrunnable ones last', () => {
    const { leading, rest } = waysForEngine(ways, 'llama', speed);
    expect(leading.map((w) => w.id)).toEqual(['q/llama/mtp', 'q/llama/none']);
    expect(rest.map((w) => w.id)).toEqual(['q/flyx/dspine', 'q/flyx/mtp', 'q/basalt/pack']);
  });

  it('keeps the catalog order when no way runs on the engine in use', () => {
    const { leading, rest } = waysForEngine(ways, 'mlx', speed);
    expect(leading).toBe(ways);
    expect(rest).toEqual([]);
  });
});

describe('which installed families have measured ways to run', () => {
  it('finds the key from a source repository when the family name does not carry it', () => {
    const local = [{ id: 'x', name: 'model-q4_k_m', path: '/x', sizeBytes: 1, sourceRepo: 'lmstudio-community/Qwen3.8-27B-GGUF' }];
    expect(waysKeyOf({ name: 'model', local, catalog: [] } as never)).toBe('qwen3.8-27b');
    expect(waysKeyOf({ name: 'Gemma-4-E4B', local: [], catalog: [] } as never)).toBeNull();
  });
});
