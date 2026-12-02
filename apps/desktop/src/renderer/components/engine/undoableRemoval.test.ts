import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOAST_EXIT_MS, TOAST_MS } from '../../toastQueue.js';

vi.hoisted(() => {
  Object.assign(globalThis, { window: { innerWidth: 1280, addEventListener() {} }, localStorage: { getItem: () => null } });
});
const { useStore } = await import('../../store.js');
const { removeWithUndo } = await import('./undoableRemoval.js');

describe('removeWithUndo (#2406)', () => {
  beforeEach(() => { vi.useFakeTimers(); useStore.setState({ toasts: [] }); });
  afterEach(() => vi.useRealTimers());

  const start = (commit: () => Promise<string | void>) => {
    const hidden: boolean[] = [];
    const id = removeWithUndo({ message: 'Deleted Qwen3 8B from this computer.', hide: (h) => hidden.push(h), commit });
    return { id, hidden };
  };

  it('hides the item at once and removes it only once the toast leaves', async () => {
    const commit = vi.fn(async () => {});
    const { hidden } = start(commit);
    expect(hidden).toEqual([true]);
    expect(useStore.getState().toasts[0]).toMatchObject({ message: 'Deleted Qwen3 8B from this computer.', action: 'Undo' });
    expect(commit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TOAST_MS);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(hidden).toEqual([true]);
  });

  it('Undo brings the item back and removes nothing', async () => {
    const commit = vi.fn(async () => {});
    const { id, hidden } = start(commit);
    useStore.getState().runToastAction(id);
    await vi.advanceTimersByTimeAsync(TOAST_MS + TOAST_EXIT_MS);
    expect(commit).not.toHaveBeenCalled();
    expect(hidden).toEqual([true, false]);
  });

  it('closing the toast is not Undo: the removal goes ahead', async () => {
    const commit = vi.fn(async () => {});
    const { id } = start(commit);
    useStore.getState().dismissToast(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('a removal that fails brings the item back and says why', async () => {
    const { hidden } = start(async () => 'The model is loaded. Unload it, then delete it.');
    await vi.advanceTimersByTimeAsync(TOAST_MS);
    expect(hidden).toEqual([true, false]);
    expect(useStore.getState().toasts.find((t) => t.kind === 'error')?.message).toBe('The model is loaded. Unload it, then delete it.');
  });

  it('a removal that throws does the same', async () => {
    const { hidden } = start(async () => { throw new Error('disk busy'); });
    await vi.advanceTimersByTimeAsync(TOAST_MS);
    expect(hidden).toEqual([true, false]);
    expect(useStore.getState().toasts.find((t) => t.kind === 'error')?.message).toBe('disk busy');
  });
});
