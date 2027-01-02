import { expect, it } from 'vitest';
import { contextAt, contextStop, poolUse } from './ModelDetailsParts.js';
import { memoryPools, serverOf } from './usePickerServers.js';

const GB = 1024 ** 3;

it('moves context 1K at a time and ends on the model’s own maximum', () => {
  expect(contextAt(33, 131072)).toBe(33 * 1024);
  expect(contextAt(40, 40000)).toBe(40000);
  expect(contextStop(40000, 40000)).toBe(40);
  expect(contextStop(1, 131072)).toBe(4);
  expect(contextStop(2048, 2048)).toBe(2);
});

it('adds a model that is not loaded, and takes a loaded one out of what is in use', () => {
  const pool = { key: 'vram' as const, label: 'VRAM', totalBytes: 32 * GB, usedBytes: 20 * GB };
  expect(poolUse(pool, { vram: 15 * GB }, false)).toEqual({ others: 20 * GB, own: 15 * GB, after: 35 * GB, over: true });
  expect(poolUse(pool, { vram: 15 * GB }, true)).toEqual({ others: 5 * GB, own: 15 * GB, after: 20 * GB, over: false });
  // An estimate larger than what is in use never makes the rest negative.
  expect(poolUse(pool, { vram: 25 * GB }, true).others).toBe(0);
});

it('reports VRAM and RAM apart, and says when they are one memory', () => {
  const gpu = { totalMB: 1024, usedMB: 512, unified: true } as never;
  const system = { memTotalMB: 2048, memUsedMB: 1024 } as never;
  expect(memoryPools(gpu, system).map((p) => [p.key, p.usedBytes, p.shared])).toEqual([['vram', GB / 2, true], ['ram', GB, undefined]]);
  expect(memoryPools(null, null)).toEqual([]);
});

it('finds the Model Server behind a provider', () => {
  expect(serverOf({ id: 'nekko-engine' })).toEqual({ id: 'here' });
  expect(serverOf({ id: 'computer:win', computerId: 'win' })).toEqual({ id: 'win', computerId: 'win' });
  expect(serverOf({ id: '@win:nekko-engine' })).toEqual({ id: 'win', computerId: 'win' });
  expect(serverOf({ id: '@win:cloud' })).toBeNull();
  expect(serverOf({ id: 'ollama' })).toBeNull();
});
