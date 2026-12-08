import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_TOASTS, overflowToasts, TOAST_EXIT_MS, TOAST_MS } from './toastQueue.js';

vi.hoisted(() => {
  Object.assign(globalThis, { window: { innerWidth: 1280, addEventListener() {} }, localStorage: { getItem: () => null } });
});
const { useStore } = await import('./store.js');

const t = (id: string, kind: 'info' | 'error' | 'success' = 'info', leaving?: boolean) => ({ id, kind, leaving });

describe('overflowToasts', () => {
  it('keeps up to the cap', () => {
    expect(overflowToasts([t('a'), t('b'), t('c')])).toEqual([]);
  });

  it('drops the oldest past the cap', () => {
    expect(overflowToasts([t('a'), t('b'), t('c'), t('d'), t('e')])).toEqual(['a', 'b']);
  });

  it('drops older infos before an older error', () => {
    expect(overflowToasts([t('err', 'error'), t('b'), t('c'), t('d')])).toEqual(['b']);
  });

  it('never drops the newest, even an info among errors', () => {
    expect(overflowToasts([t('e1', 'error'), t('e2', 'error'), t('e3', 'error'), t('new')])).toEqual(['e1']);
  });

  it('does not count toasts already leaving', () => {
    expect(overflowToasts([t('a', 'info', true), t('b'), t('c'), t('d')])).toEqual([]);
  });
});

describe('store toasts', () => {
  beforeEach(() => { vi.useFakeTimers(); useStore.setState({ toasts: [] }); });
  afterEach(() => vi.useRealTimers());
  const live = () => useStore.getState().toasts.filter((x) => !x.leaving);

  it(`shows at most ${MAX_TOASTS} at once`, () => {
    const { pushToast } = useStore.getState();
    for (let i = 0; i < 6; i++) pushToast('info', `n${i}`);
    expect(live().map((x) => x.message)).toEqual(['n3', 'n4', 'n5']);
    vi.advanceTimersByTime(TOAST_EXIT_MS);
    expect(useStore.getState().toasts).toHaveLength(3);
  });

  it('times infos out but keeps errors until dismissed', () => {
    const { pushToast } = useStore.getState();
    pushToast('info', 'saved');
    pushToast('error', 'failed');
    vi.advanceTimersByTime(TOAST_MS + TOAST_EXIT_MS);
    expect(useStore.getState().toasts.map((x) => x.message)).toEqual(['failed']);
    vi.advanceTimersByTime(60_000);
    expect(useStore.getState().toasts).toHaveLength(1);
    useStore.getState().dismissToast(useStore.getState().toasts[0].id);
    expect(useStore.getState().toasts[0].leaving).toBe(true);
    vi.advanceTimersByTime(TOAST_EXIT_MS);
    expect(useStore.getState().toasts).toEqual([]);
  });

  it('folds an identical message into the one showing, with a count, as the newest', () => {
    const { pushToast } = useStore.getState();
    pushToast('error', 'Could not open Simulator');
    pushToast('info', 'saved');
    pushToast('error', 'Could not open Simulator');
    pushToast('error', 'Could not open Simulator');
    expect(live().map((x) => [x.message, x.count])).toEqual([['saved', undefined], ['Could not open Simulator', 3]]);
  });

  it('keeps different accounts apart and updates the time on a repeat', () => {
    const { pushToast } = useStore.getState();
    const message = 'Usage limit reached';
    const work = pushToast('error', message, { context: { at: 1, providerId: 'work', label: 'Work' } });
    const personal = pushToast('error', message, { context: { at: 2, providerId: 'personal', label: 'Personal' } });
    expect(pushToast('error', message, { context: { at: 3, providerId: 'work', label: 'Work' } })).toBe(work);
    expect(live().map(({ id, count, context }) => [id, count, context?.at])).toEqual([[personal, undefined, 2], [work, 2, 3]]);
  });

  it('keeps the same text of a different kind apart', () => {
    const { pushToast } = useStore.getState();
    pushToast('info', 'done');
    pushToast('success', 'done');
    expect(live()).toHaveLength(2);
  });

  it('restarts an info timeout when it repeats', () => {
    const { pushToast } = useStore.getState();
    pushToast('info', 'saved');
    vi.advanceTimersByTime(TOAST_MS - 1000);
    pushToast('info', 'saved');
    vi.advanceTimersByTime(TOAST_MS - 1000);
    expect(live().map((x) => x.count)).toEqual([2]);
    vi.advanceTimersByTime(1000);
    expect(live()).toEqual([]);
  });

  it('starts fresh once the earlier copy is dismissed', () => {
    const { pushToast } = useStore.getState();
    pushToast('error', 'failed');
    useStore.getState().dismissToast(useStore.getState().toasts[0].id);
    pushToast('error', 'failed');
    expect(live().map((x) => x.count)).toEqual([undefined]);
  });

  it('gives toasts pushed in the same millisecond distinct ids', () => {
    const { pushToast } = useStore.getState();
    pushToast('info', 'a');
    pushToast('info', 'b');
    const [a, b] = useStore.getState().toasts;
    expect(a.id).not.toBe(b.id);
  });
});

describe('toast actions (#2406)', () => {
  beforeEach(() => { vi.useFakeTimers(); useStore.setState({ toasts: [] }); });
  afterEach(() => vi.useRealTimers());

  it('runs the action once, then ends the toast with reason action', () => {
    const run = vi.fn();
    const ends: string[] = [];
    const id = useStore.getState().pushToast('success', 'Model removed', { action: { label: 'Undo', run }, onEnd: (r) => ends.push(r) });
    expect(useStore.getState().toasts[0]).toMatchObject({ id, action: 'Undo' });
    useStore.getState().runToastAction(id);
    useStore.getState().runToastAction(id);
    vi.advanceTimersByTime(TOAST_MS + TOAST_EXIT_MS);
    expect(run).toHaveBeenCalledTimes(1);
    expect(ends).toEqual(['action']);
    expect(useStore.getState().toasts).toEqual([]);
  });

  it('says why it ended when no one pressed the action: timeout, close or overflow', () => {
    const ends: Record<string, string[]> = { timeout: [], closed: [], pushed: [] };
    const { pushToast } = useStore.getState();
    pushToast('success', 'one', { action: { label: 'Undo', run: () => {} }, onEnd: (r) => ends.timeout.push(r) });
    vi.advanceTimersByTime(TOAST_MS);
    const closed = pushToast('success', 'two', { action: { label: 'Undo', run: () => {} }, onEnd: (r) => ends.closed.push(r) });
    useStore.getState().dismissToast(closed);
    pushToast('success', 'three', { action: { label: 'Undo', run: () => {} }, onEnd: (r) => ends.pushed.push(r) });
    for (let i = 0; i < MAX_TOASTS; i++) pushToast('info', `newer ${i}`);
    vi.advanceTimersByTime(TOAST_MS + TOAST_EXIT_MS);
    expect(ends).toEqual({ timeout: ['timeout'], closed: ['dismissed'], pushed: ['overflow'] });
  });

  it('never folds an action toast into another, even with the same message', () => {
    const { pushToast } = useStore.getState();
    const a = pushToast('success', 'Model removed', { action: { label: 'Undo', run: () => {} } });
    const b = pushToast('success', 'Model removed', { action: { label: 'Undo', run: () => {} } });
    expect(a).not.toBe(b);
    expect(useStore.getState().toasts.filter((x) => !x.leaving)).toHaveLength(2);
    // A plain toast with that message does not fold into an action one either.
    pushToast('success', 'Model removed');
    expect(useStore.getState().toasts.filter((x) => !x.leaving).map((x) => x.count ?? 1)).toEqual([1, 1, 1]);
  });
});
