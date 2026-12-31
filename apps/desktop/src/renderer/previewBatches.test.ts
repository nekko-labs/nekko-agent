import { afterEach, expect, it, vi } from 'vitest';
import { previewBatches } from './previewBatches.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('coalesces rows and tiles, sends 32 at a time, and allows two live reads', async () => {
  vi.useFakeTimers();
  const finish: (() => void)[] = [];
  const read = vi.fn((items: number[]) => new Promise<number[]>(resolve => { finish.push(() => resolve(items)); }));
  const ask = previewBatches(32, read);
  const tile = vi.fn(), row = vi.fn();
  for (let i = 0; i < 70; i++) ask(`${i}`, i, 'visible', tile);
  await vi.advanceTimersByTimeAsync(20);
  expect(read.mock.calls.map(([batch]) => batch.length)).toEqual([32, 32]);
  ask('2', 2, 'visible', row);
  finish.shift()!();
  await vi.advanceTimersByTimeAsync(20);
  expect(read.mock.calls.map(([batch]) => batch.length)).toEqual([32, 32, 6]);
  expect(row).toHaveBeenCalledExactlyOnceWith(2);
  finish.forEach(resolve => resolve());
  await vi.advanceTimersByTimeAsync(1);
  expect(tile).toHaveBeenCalledTimes(70);
});

it('prioritizes a visible miss over nearby items, cancels old jobs, and waits for idle', async () => {
  vi.useFakeTimers();
  const idle: (() => void)[] = [];
  vi.stubGlobal('requestIdleCallback', (run: () => void) => idle.push(run));
  const read = vi.fn(async (items: string[]) => items);
  const ask = previewBatches(32, read);
  const receive = vi.fn();
  ask('far', 'far', 'away', receive);
  ask('next', 'next', 'near', receive);
  ask('gone', 'gone', 'visible', receive)();
  ask('now', 'now', 'visible', receive);
  await vi.advanceTimersByTimeAsync(20);
  expect(read).toHaveBeenCalledExactlyOnceWith(['now']);
  idle.shift()!();
  await vi.advanceTimersByTimeAsync(1);
  expect(receive.mock.calls.flat()).toEqual(['now', 'next']);
});
