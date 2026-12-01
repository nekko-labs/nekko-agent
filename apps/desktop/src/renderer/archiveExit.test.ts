import { afterEach, describe, expect, it, vi } from 'vitest';
import { archiveWithExit, GROUP_SETTLE_MS, leavingGroup, scatterStardust, STARDUST_MS } from './archiveExit.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const makeElement = () => ({
  className: '',
  style: { left: '', top: '', setProperty: vi.fn() },
  setAttribute: vi.fn(),
  append: vi.fn(),
  remove: vi.fn(),
});

function makeRow() {
  const animations: { keyframes: Keyframe[]; cancel: ReturnType<typeof vi.fn> }[] = [];
  const row = {
    dataset: {} as Record<string, string>,
    style: { pointerEvents: '' },
    getBoundingClientRect: () => ({ left: 10, top: 100, width: 200, height: 40 }),
    animate: vi.fn((keyframes: Keyframe[]) => {
      const animation = { keyframes, cancel: vi.fn(), finished: Promise.resolve() };
      animations.push(animation);
      return animation;
    }),
  };
  return { row, animations };
}

function stubPage(reducedMotion: boolean) {
  const append = vi.fn();
  vi.stubGlobal('document', { createElement: vi.fn(makeElement), body: { append } });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: reducedMotion }), setTimeout: vi.fn() as unknown as typeof setTimeout });
  vi.stubGlobal('getComputedStyle', () => ({ marginTop: '2px', marginBottom: '0px' }));
  return { append };
}

describe('archive exit', () => {
  it('archives straight away, without animating, for reduced motion', async () => {
    const { append } = stubPage(true);
    const { row } = makeRow();
    const archive = vi.fn(async () => true);
    await archiveWithExit(row as unknown as HTMLElement, archive);
    expect(archive).toHaveBeenCalledOnce();
    expect(row.animate).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('closes the row to the left and collapses its height, then archives (#2187)', async () => {
    const { append } = stubPage(false);
    const { row, animations } = makeRow();
    const archive = vi.fn(async () => {
      // The exit has played first, so a quick engine cannot pull the row (or its group) mid-exit.
      expect(animations).toHaveLength(2);
      expect(append).toHaveBeenCalledOnce();
      return true;
    });
    await archiveWithExit(row as unknown as HTMLElement, archive);
    expect(archive).toHaveBeenCalledOnce();
    expect(animations[0].keyframes.at(-1)?.clipPath).toBe('inset(0 100% 0 0 round 8px)');
    expect(animations[1].keyframes[0].height).toBe('40px');
    expect(animations[1].keyframes.at(-1)?.height).toBe('0px');
    expect(animations[0].cancel).not.toHaveBeenCalled();
    expect(append).toHaveBeenCalledOnce();
  });

  it('puts the row back when archiving fails', async () => {
    stubPage(false);
    const { row, animations } = makeRow();
    await archiveWithExit(row as unknown as HTMLElement, async () => false);
    expect(animations.every((a) => a.cancel.mock.calls.length === 1)).toBe(true);
    expect(row.style.pointerEvents).toBe('');
    expect(row.dataset.archiving).toBeUndefined();
  });

  it('ignores a second click while the row is already leaving', async () => {
    stubPage(false);
    const { row } = makeRow();
    row.dataset.archiving = 'true';
    const archive = vi.fn(async () => true);
    await archiveWithExit(row as unknown as HTMLElement, archive);
    expect(archive).not.toHaveBeenCalled();
  });

  it('does not wait on animations that never finish', async () => {
    stubPage(false);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), setTimeout });
    const { row } = makeRow();
    row.animate.mockImplementation((keyframes: Keyframe[]) => ({ keyframes, cancel: vi.fn(), finished: new Promise<never>(() => {}) }));
    const archive = vi.fn(async () => true);
    await archiveWithExit(row as unknown as HTMLElement, archive);
    expect(archive).toHaveBeenCalledOnce();
  });

  it('still archives when the row is not on screen', async () => {
    stubPage(false);
    const archive = vi.fn(async () => true);
    await archiveWithExit(null, archive);
    expect(archive).toHaveBeenCalledOnce();
  });

  it('anchors the stardust at the left edge of the row and clears it after its run', () => {
    vi.useFakeTimers();
    const dust = makeElement();
    const createElement = vi.fn().mockReturnValueOnce(dust).mockImplementation(makeElement);
    const append = vi.fn();
    vi.stubGlobal('document', { createElement, body: { append } });
    vi.stubGlobal('window', { setTimeout });
    scatterStardust({ left: 10, top: 100, width: 200, height: 40 });
    expect(dust.className).toBe('archive-stardust');
    expect(dust.style.left).toBe('16px');
    expect(dust.style.top).toBe('120px');
    expect(dust.append).toHaveBeenCalledTimes(14);
    expect(append).toHaveBeenCalledWith(dust);
    vi.advanceTimersByTime(STARDUST_MS - 1);
    expect(dust.remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(dust.remove).toHaveBeenCalledOnce();
  });
});

describe('archiving the last card of a group (#2187)', () => {
  type Fake = { dataset: Record<string, string>; contains: (n: unknown) => boolean; closest: (sel: string) => unknown };
  function groupWith(cards: number, opts: { leaves?: boolean } = {}) {
    const animations: { keyframes: Keyframe[]; cancel: ReturnType<typeof vi.fn> }[] = [];
    const animate = vi.fn((keyframes: Keyframe[]) => {
      const a = { keyframes, cancel: vi.fn(), finished: Promise.resolve() };
      animations.push(a);
      return a;
    });
    const group = {
      dataset: {} as Record<string, string>,
      isConnected: true,
      getBoundingClientRect: () => ({ left: 0, top: 80, width: 240, height: 96 }),
      animate,
      querySelectorAll: () => list,
    };
    const list: Fake[] = Array.from({ length: cards }, () => ({ dataset: {}, contains: () => false, closest: () => null }));
    const row = {
      ...list[0],
      style: { pointerEvents: '' },
      getBoundingClientRect: () => ({ left: 10, top: 100, width: 200, height: 40 }),
      animate,
      closest: (sel: string) => (opts.leaves !== false && sel.includes('data-leaves-when-empty') ? group : null),
    };
    list[0] = row as unknown as Fake;
    return { group, row, animations, list };
  }

  it('folds a group that leaves when empty, heading and all, when its only card goes', async () => {
    stubPage(false);
    const { group, row, animations } = groupWith(1);
    expect(leavingGroup(row as unknown as HTMLElement)).toBe(group);
    await archiveWithExit(row as unknown as HTMLElement, async () => true);
    expect(animations[1].keyframes[0].height).toBe('96px');
    expect(animations[1].keyframes.at(-1)?.height).toBe('0px');
    expect(group.dataset.leaving).toBe('true');
  });

  it('folds only the row while another card stays, or when the group keeps its heading', () => {
    stubPage(false);
    expect(leavingGroup(groupWith(2).row as unknown as HTMLElement)).toBeNull();
    expect(leavingGroup(groupWith(1, { leaves: false }).row as unknown as HTMLElement)).toBeNull();
    const both = groupWith(2);
    both.list[1].dataset.archiving = 'true';
    // Archiving every card of the group at once folds the group too.
    expect(leavingGroup(both.row as unknown as HTMLElement)).toBe(both.group);
  });

  it('opens the group again when archiving fails, or when the panel keeps it', async () => {
    stubPage(false);
    const failed = groupWith(1);
    await archiveWithExit(failed.row as unknown as HTMLElement, async () => false);
    expect(failed.animations[1].cancel).toHaveBeenCalledOnce();
    expect(failed.group.dataset.leaving).toBeUndefined();

    vi.useFakeTimers();
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), setTimeout });
    const kept = groupWith(1);
    await archiveWithExit(kept.row as unknown as HTMLElement, async () => true);
    vi.advanceTimersByTime(GROUP_SETTLE_MS);
    expect(kept.animations[1].cancel).toHaveBeenCalledOnce();
    expect(kept.group.dataset.leaving).toBeUndefined();
  });
});
