import { describe, expect, it } from 'vitest';
import { setEngineBackend, type Recommendation } from '@nekko-agent/shared';
import {
  contextPerSession,
  contextStops,
  differsFromLoaded,
  differsFromSaved,
  expertCacheMiB,
  fromPreset,
  fromRecommendation,
  keepOf,
  keepParams,
  PRECISIONS,
  precisionOf,
  runOnOf,
  toPlacementRequest,
} from './loadSettings.js';

const moe = { layers: 48, sizeBytes: 45 * 1024 ** 3, weightLayout: { expertShare: 21 / 45, ffnShare: 0, tableShare: 21 / 45 } };

describe('load settings', () => {
  it('defaults thinking on and retains the local model Expert override', () => {
    expect(fromPreset().params.thinking !== false).toBe(true);
    expect(fromPreset({}).params.thinking !== false).toBe(true);
    expect(fromPreset({ thinking: false }).params.thinking).toBe(false);
    expect(fromPreset({ thinking: true }).params.thinking).toBe(true);
  });

  it('tells settings that a load from chat would not use apart from the saved ones', () => {
    const saved = fromPreset({ contextTokens: 32768, gpuLayers: 36, budgetFraction: 0.9, splitPreset: 'custom' }).params;
    expect(differsFromSaved({ gpuLayers: 36, contextTokens: 32768 }, saved)).toBe(false);
    expect(differsFromSaved({ ...saved, speculative: undefined }, saved)).toBe(false);
    expect(differsFromSaved({ ...saved, speculative: false }, saved)).toBe(true);
    expect(differsFromSaved({ ...saved, gpuLayers: undefined }, saved)).toBe(true);
    expect(differsFromSaved({ ...saved, gpuLayers: null as unknown as number }, saved)).toBe(true);
    expect(differsFromSaved({ contextTokens: 8192 }, fromPreset().params)).toBe(true);
  });

  it('tells saved settings the running copy was not loaded with', () => {
    // A load from chat passes the saved preset as is; the drawer passes what it shows.
    const preset = { contextTokens: 32768, kvCacheDtype: 'f16' as const, parallelSlots: 1, budgetFraction: 0.9 };
    const saved = fromPreset({ ...preset, speculative: false }).params;
    expect(differsFromLoaded(saved, preset)).toBe(true);
    expect(differsFromLoaded(saved, { ...preset, speculative: false })).toBe(false);
    expect(differsFromLoaded({ ...saved, thinking: false, ttlSeconds: 60 }, { ...preset, speculative: false })).toBe(false);
    expect(differsFromLoaded({ ...saved, speculative: false, seed: undefined }, { ...preset, speculative: false })).toBe(false);
    expect(differsFromLoaded({ contextTokens: 8192, diffusion: { vae: 'vae.gguf' } }, { contextTokens: 8192 })).toBe(true);
  });

  it('reads where it runs off the launch parameters', () => {
    expect(runOnOf({}, 48)).toBe('gpu');
    expect(runOnOf({ gpuLayers: 48 }, 48)).toBe('gpu');
    expect(runOnOf({ gpuLayers: 0 }, 48)).toBe('cpu');
    expect(runOnOf({ gpuLayers: 20 }, 48)).toBe('hybrid');
    expect(runOnOf({ gpuLayers: 48, cpuMoeLayers: 40 }, 48)).toBe('hybrid');
    expect(runOnOf({ gpuLayers: 48, kvOnGpu: false }, 48)).toBe('hybrid');
  });

  it('shows context per session and launches the whole pool', () => {
    expect(contextPerSession({ contextTokens: 131072, parallelSlots: 2 })).toBe(65536);
    const rec = { runOn: 'hybrid', contextTokens: 65536, sessions: 2, kvCacheDtype: 'q8_0', gpuLayers: 48, cpuMoeLayers: 40, cpuFfnLayers: 0, kvOnGpu: true, mmap: true, pin: false, tablesOnDisk: true, moeCacheBytes: 0 } as Recommendation['request'];
    const p = fromRecommendation(rec, moe);
    expect(p).toMatchObject({ contextTokens: 131072, parallelSlots: 2, cpuMoeLayers: 40, gpuLayers: 48, lazyTables: true, ttlSeconds: 0 });
    expect(toPlacementRequest(p, moe)).toMatchObject({ runOn: 'hybrid', contextTokens: 65536, sessions: 2, cpuMoeLayers: 40, tablesOnDisk: true });
  });

  it('keeps settings the solver does not decide', () => {
    const rec = { runOn: 'gpu', contextTokens: 32768, sessions: 1, kvCacheDtype: 'f16', gpuLayers: 48, cpuMoeLayers: 0, cpuFfnLayers: 0, kvOnGpu: true, mmap: true, pin: false, tablesOnDisk: true, moeCacheBytes: 0 } as Recommendation['request'];
    const p = fromRecommendation(rec, moe, { thinking: false, seed: 7, mlock: true, ttlSeconds: 0, cpuMoeLayers: 10 });
    expect(p.seed).toBe(7);
    expect(p.thinking).toBe(false);
    expect(p.mlock).toBe(true);
    expect(p.cpuMoeLayers).toBeUndefined();
    expect(p.parallelSlots).toBeUndefined();
  });

  it('maps keep in memory onto the idle limit and pinning', () => {
    for (const level of [0, 1, 2]) expect(keepOf(keepParams(level))).toBe(level);
  });

  it('offers the model maximum as the last context stop', () => {
    expect(contextStops(40960).at(-1)).toBe(40960);
    expect(contextStops(262144).at(-1)).toBe(262144);
  });

  it('steps context by 10k, sticking only to the recommendation', () => {
    const k = 1024;
    expect(contextStops(64 * k)).toEqual([4 * k, 10 * k, 20 * k, 30 * k, 40 * k, 50 * k, 64 * k]);
    // 260k sits within half a step of a 256k recommendation, so it gives way.
    const stops = contextStops(1024 * k, 256 * k);
    expect(stops.filter((s) => s > 240 * k && s < 280 * k)).toEqual([250 * k, 256 * k, 270 * k]);
    // The 1020k stop beside the 1024k maximum would read the same, so it gives way too.
    expect(stops.slice(-2)).toEqual([1010 * k, 1024 * k]);
    for (const [a, b] of stops.slice(1).map((s, i) => [stops[i], s])) expect(b - a).toBeLessThanOrEqual(10 * k + 6 * k);
    expect(contextStops(2048)).toEqual([2048]);
  });

  it('strips the drawer-only fields of a saved preset', () => {
    expect(fromPreset({ contextTokens: 8192, budgetFraction: 0.75, splitPreset: 'experts' })).toEqual({ params: { contextTokens: 8192 }, split: 'experts' });
  });

  it('sizes the expert cache from spare VRAM, and skips a tiny one', () => {
    const plan = { spareVramBytes: 1024 ** 3 } as Parameters<typeof expertCacheMiB>[0];
    expect(expertCacheMiB(plan, moe)).toBe(1024);
    expect(expertCacheMiB({ ...plan, spareVramBytes: 100 * 1024 ** 2 }, moe)).toBeUndefined();
  });
});

describe('the engine KV default follows its backend (#3825)', () => {
  it('reads f16 on CUDA and q8_0 elsewhere for a load that names none', () => {
    const at = (dtype: string) => PRECISIONS.findIndex((x) => x.dtype === dtype);
    try {
      setEngineBackend('metal');
      expect(precisionOf({})).toBe(at('q8_0'));
      expect(toPlacementRequest({}, moe).kvCacheDtype).toBe('q8_0');
      setEngineBackend('cuda');
      expect(precisionOf({})).toBe(at('f16'));
      expect(toPlacementRequest({}, moe).kvCacheDtype).toBe('f16');
      expect(precisionOf({ kvCacheDtype: 'q4_0' })).toBe(at('q4_0'));
    } finally {
      setEngineBackend(undefined);
    }
  });
});
