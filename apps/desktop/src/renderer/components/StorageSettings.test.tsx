// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CloudStatus, IdleScanProgress, RemoveWorktreeTarget, RunnerImage, StorageUsage } from '@nekko-agent/shared';
import { StorageSettings, formatBytes } from './StorageSettings.js';
import { readReview, week, type ReviewPreview } from './storageReview.js';
import { DEFAULT_PROFILE } from '../profiles.js';
import { useStore } from '../store.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
// jsdom has no SMIL clock; the refresh icon's motion pauses it on mount.
for (const m of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime']) (SVGElement.prototype as unknown as Record<string, unknown>)[m] ??= () => {};

// jsdom does not implement scrollIntoView; suggestions call it on the next frame.
Element.prototype.scrollIntoView ??= () => {};

const GB = 1e9;
const usage = (over: Partial<Record<string, number | null>> = {}): StorageUsage => ({
  measuredAt: Date.now() - 120_000,
  measuring: false,
  disk: { total: 2e12, free: 14 * GB },
  worktreeBytes: {},
  categories: [
    { id: 'worktrees', bytes: 'worktrees' in over ? over.worktrees! : 180 * GB, detail: { count: 158, buildOutputBytes: 135 * GB } },
    { id: 'runners', bytes: 'runners' in over ? over.runners! : 134 * GB },
    { id: 'models', bytes: 53 * GB, detail: { elsewhere: false } },
    { id: 'history', bytes: 'history' in over ? (over.history ?? null) : 1.2 * GB, detail: { picturesBytes: 113e6 } },
    { id: 'caches', bytes: 1.9 * GB },
    { id: 'other', bytes: 70e6 },
  ],
});

const images: RunnerImage[] = [
  { name: 'images/default', bytes: 55 * GB, modifiedAt: 0, inUse: true, kind: 'macos' },
  { name: 'old-image-tart-2026-10-29', bytes: 76 * GB, modifiedAt: Date.UTC(2026, 9, 29), inUse: false, kind: 'other' },
];

const preview: ReviewPreview = {
  idle: [
    { root: '/r/.worktrees/compact-agents-panel', projectName: 'nekko-agent', branch: 'compact-agents-panel', head: 'aaaaaaa1', reviewKey: 'a-id', bytes: 2 * GB, reason: 'pushed' },
    { root: '/r/.worktrees/p4-fleet', projectName: 'nekko-agent', branch: 'feat/p4-fleet', head: 'bbbbbbb2', reviewKey: 'b-id', bytes: 1 * GB, reason: 'merged' },
    { root: '/r/.worktrees/merge-sweep', projectName: 'nekko-agent', branch: null, head: '8c1e0a2ff', bytes: null, reason: 'pushed' },
  ],
  kept: { recent: 2, dirty: 1 },
};

const GiB = 2 ** 30;
const cloud = (plan: string, bytes: number, parts = { chats: 1.6 * GiB, library: 0.9 * GiB, revisions: 0.3 * GiB, shares: 80 * 2 ** 20 }) => ({
  signedIn: true,
  account: { email: 'you@example.com', plan, canSync: plan !== 'free' },
  sync: { usage: plan === 'free' ? { bytes: 0, limit: 0 } : { bytes, limit: plan === 'team' ? 20 * 2 ** 30 : 5 * 2 ** 30, parts } },
}) as unknown as CloudStatus;

let root: Root | undefined;
let host: HTMLDivElement;
const unmount = () => { act(() => root?.unmount()); root = undefined; host?.remove(); };
afterEach(() => { unmount(); localStorage.clear(); useStore.setState({ settings: null }); });

const targetRoots = (targets: RemoveWorktreeTarget[]) => targets.map(target => typeof target === 'string' ? target : target.root);

function api(over: Record<string, unknown> = {}) {
  const a = {
    getStorageUsage: vi.fn(async () => usage()),
    listRunnerImages: vi.fn(async () => images),
    scanIdleWorktrees: vi.fn(async ({ action }: { action: string }) => action === 'cancel' ? null : { id: 1, total: 6, checked: 6, preview }),
    removeWorktrees: vi.fn(async (targets: RemoveWorktreeTarget[]) => ({ removed: targetRoots(targets), freed: 3 * GB, failed: [] })),
    removeRunnerImage: vi.fn(async () => ({ freed: 76 * GB })),
    clearAppCaches: vi.fn(async () => {}),
    cloudStatus: vi.fn(async () => cloud('pro', 2.8 * GiB)),
    getHistoryUsage: vi.fn(async () => ({ bytes: 1.2 * GB, count: 212 })),
    clearHistory: vi.fn(async () => 0),
    ...over,
  };
  (window as unknown as { nekko: unknown }).nekko = a;
  return a;
}

async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(<StorageSettings goTo={() => {}} openView={() => {}} refreshSessions={async () => {}} />); });
  await act(async () => {});
}

const rowIds = () => [...host.querySelectorAll('[data-storage-row]')].map((r) => r.getAttribute('data-storage-row'));
const banner = () => host.querySelector('[data-storage-banner]') as HTMLElement;
const row = (id: string) => host.querySelector(`[data-storage-row="${id}"]`) as HTMLElement;
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;
const checkbox = (i: number) => host.querySelector<HTMLInputElement>(`input[data-worktree="${preview.idle[i].root}"]`)!;
const field = (name: string) => host.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!;
const change = async (el: HTMLSelectElement, value: string) => { await act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); }); };
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); await act(async () => {}); };

describe('formatBytes', () => {
  it('uses decimal units, one decimal under 10', () => {
    expect(formatBytes(0)).toBe('0 KB');
    expect([formatBytes(14 * GB), formatBytes(1.9 * GB), formatBytes(113e6), formatBytes(2e12), formatBytes(1.6e12), formatBytes(512)]).toEqual(['14 GB', '1.9 GB', '113 MB', '2 TB', '1.6 TB', '1 KB']);
  });
});

describe('Settings → Storage', () => {
  it('previews and confirms build output separately without navigating away or removing a checkout', async () => {
    const output = { root: '/r/.worktrees/fixture', path: 'target/debug/incremental', bytes: 2 * GB, token: 'disposable' };
    const worktreeOutputs = vi.fn(async ({ action }) => action === 'available' ? true : action === 'preview'
      ? { offered: [output], kept: 1 } : { files: 3, freed: output.bytes, complete: true });
    const a = api({ worktreeOutputs });
    await mount();
    await click(button('Clean build output…'));
    expect(host.querySelector('[role=alertdialog]')).toBeNull();
    expect(host.textContent).toContain(output.path);
    await click(host.querySelector('[type=radio]')!);
    expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('2 GB');
    await click(button('Cancel'));
    expect(worktreeOutputs.mock.calls.map(([r]) => r.action)).toEqual(['available', 'preview']);
    await click(button('Clean build output…'));
    await click(host.querySelector('[type=radio]')!);
    await click(button('Clean build output'));
    expect(worktreeOutputs).toHaveBeenLastCalledWith({ action: 'clean', root: output.root, token: output.token });
    expect(a.scanIdleWorktrees).not.toHaveBeenCalled();
    expect(a.removeWorktrees).not.toHaveBeenCalled();
    expect(a.getStorageUsage).toHaveBeenLastCalledWith(true);
    expect(host.textContent).toContain('The checkout is still here.');
    await click(button('Done'));
    expect(row('worktrees')).toBeTruthy();
  });

  it('keeps a refused build output cleanup in Storage without refreshing or retrying', async () => {
    const worktreeOutputs = vi.fn(async ({ action }) => {
      if (action === 'available') return true;
      if (action === 'preview') return { offered: [{ root: '/r/fixture', path: 'target/debug/incremental', bytes: GB, token: 'old' }], kept: 0 };
      throw new Error('This preview is no longer current.');
    });
    const a = api({ worktreeOutputs });
    await mount();
    await click(button('Clean build output…'));
    await click(host.querySelector('[type=radio]')!);
    await click(button('Clean build output'));
    expect(host.querySelector('[role=alert]')?.textContent).toContain('no longer current');
    expect(button('Clean build output')).toBeUndefined();
    expect(a.getStorageUsage).toHaveBeenCalledTimes(1);
    expect(a.removeWorktrees).not.toHaveBeenCalled();
  });

  it('shows the disk and each category largest first, unmeasured last', async () => {
    api({ getStorageUsage: vi.fn(async () => usage({ history: null })) });
    await mount();
    expect(banner().textContent).toContain('14 GB free');
    expect(banner().textContent).toContain('of 2 TB. Nekko uses 369 GB.');
    expect(rowIds()).toEqual(['worktrees', 'runners', 'models', 'caches', 'other', 'history']);
    expect(row('worktrees').textContent).toContain('180 GB');
    expect(row('worktrees').textContent).toContain('158 checkouts · 135 GB of it is build output');
    expect(row('history').textContent).toContain('Measuring…');
    expect(row('runners').textContent).toContain('1 unused old image runner · 76 GB');
  });

  it('leaves a models folder on another disk out of this disk\'s bar and says so', async () => {
    const u = usage();
    u.categories[2] = { id: 'models', bytes: 2053 * GB, detail: { elsewhere: true, elsewhereBytes: 2000 * GB } };
    api({ getStorageUsage: vi.fn(async () => u) });
    await mount();
    expect(row('models').textContent).toContain('2 TB on another disk');
    expect(host.textContent).toContain('Nekko uses 370 GB.');
  });

  it('hides runner images when there are none, and app caches outside the desktop app', async () => {
    api({ getStorageUsage: vi.fn(async () => usage({ runners: 0 })), listRunnerImages: vi.fn(async () => []), clearAppCaches: undefined });
    await mount();
    expect(rowIds()).not.toContain('runners');
    expect(rowIds()).not.toContain('caches');
  });

  it('previews idle worktrees with select all and deselect all, and removes only the ticked ones', async () => {
    const a = api();
    await mount();
    await click(button('Review idle worktrees…'));
    expect(host.textContent).toContain('0 of 3 shown selected');
    expect(host.querySelector('[role=alertdialog]')).toBeNull();
    expect(host.textContent).toContain('PR merged · nekko-agent · feat/p4-fleet');
    expect(host.textContent).toContain('detached at 8c1e0a2');
    expect(host.textContent).toContain('3 not eligible');
    expect(host.textContent).toContain('2 used in the last 3 days · 1 with uncommitted changes');
    await click(button('Select all shown'));
    expect(host.textContent).toContain('3 of 3 shown selected · 3 GB');
    await click(button('Deselect shown'));
    expect(button('Review removal…').disabled).toBe(true);
    await click(button('Select all shown'));
    await click(host.querySelector('input[data-worktree="/r/.worktrees/p4-fleet"]')!);
    expect(host.textContent).toContain('2 of 3 shown selected · 2 GB');
    await click(button('Review removal…'));
    expect(host.querySelector('[role=alertdialog]')?.textContent).toContain('2 GB estimated');
    expect(a.removeWorktrees).not.toHaveBeenCalled();
    await click(button('Remove 2 worktrees'));
    expect(a.removeWorktrees.mock.calls).toEqual([[[{ root: preview.idle[0].root, expectedReviewKey: 'a-id' }]], [[preview.idle[2].root]]]);
    expect(a.getStorageUsage).toHaveBeenLastCalledWith(true);
  });

  it('shows daemon progress and cancels without removing anything', async () => {
    vi.useFakeTimers();
    try {
      const scan = vi.fn().mockResolvedValueOnce({ id: 4, checked: 0, total: null })
        .mockResolvedValueOnce({ id: 4, checked: 37, total: 200 }).mockResolvedValue(null);
      const a = api({ scanIdleWorktrees: scan });
      await mount();
      await click(button('Review idle worktrees…'));
      const bar = () => host.querySelector('[role=progressbar]')!;
      expect(host.textContent).toContain('Finding worktrees…');
      expect(bar().getAttribute('aria-valuenow')).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(350); });
      expect(host.textContent).toContain('37 of 200 checked');
      expect(bar().getAttribute('aria-valuenow')).toBe('37');
      expect(bar().getAttribute('aria-valuemax')).toBe('200');
      await click(button('Cancel'));
      await act(async () => { await vi.advanceTimersByTimeAsync(1400); });
      expect(bar()).toBeNull();
      expect(scan.mock.calls).toEqual([[{ action: 'start' }], [{ action: 'status', id: 4 }], [{ action: 'cancel', id: 4 }]]);
      expect(a.removeWorktrees).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('cancels even if the daemon has not yet returned the scan id', async () => {
    let finish!: (status: { id: number; checked: number; total: null }) => void;
    const scan = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(null);
    api({ scanIdleWorktrees: scan });
    await mount();
    await click(button('Review idle worktrees…'));
    await click(button('Cancel'));
    await act(async () => { finish({ id: 4, checked: 0, total: null }); });
    expect(scan.mock.calls).toEqual([[{ action: 'start' }], [{ action: 'cancel', id: 4 }]]);
    expect(host.querySelector('[role=progressbar]')).toBeNull();
  });

  it('resumes the same in-flight scan after leaving Settings without cancelling or restarting it', async () => {
    vi.useFakeTimers();
    try {
      const scan = vi.fn().mockResolvedValueOnce({ id: 8, checked: 0, total: null })
        .mockResolvedValueOnce({ id: 8, checked: 6, total: 6, preview }).mockResolvedValue(null);
      api({ scanIdleWorktrees: scan });
      await mount();
      await click(button('Review idle worktrees…'));
      unmount();
      await mount();
      await click(button('Review idle worktrees…'));
      expect(scan.mock.calls).toEqual([[{ action: 'start' }]]);
      await act(async () => { await vi.advanceTimersByTimeAsync(350); });
      expect(host.textContent).toContain('0 of 3 shown selected');
      expect(scan.mock.calls).toEqual([[{ action: 'start' }], [{ action: 'status', id: 8 }], [{ action: 'cancel', id: 8 }]]);
    } finally { vi.useRealTimers(); }
  });

  it('restores scoped choices, filters and scroll, but never restores a keyless selection', async () => {
    const other = { ...DEFAULT_PROFILE, id: 'p_other' };
    const scan = { ...preview, idle: [...preview.idle, { ...preview.idle[1], root: '/r/extra', reviewKey: 'extra' }] };
    const settings = { profiles: [DEFAULT_PROFILE, other], activeProfileId: DEFAULT_PROFILE.id } as NonNullable<ReturnType<typeof useStore.getState>['settings']>;
    useStore.setState({ settings });
    const a = api({ scanIdleWorktrees: vi.fn(async () => ({ id: 1, checked: 4, total: 4, preview: scan })) });
    await mount();
    await click(button('Review idle worktrees…'));
    await click(checkbox(0));
    await click(checkbox(2));
    await change(field('Decision for p4-fleet'), 'pin');
    await change(field('Decision for extra'), 'keep');
    await click(button('Review removal…'));
    await click(button('Back to review'));
    await change(field('Worktree merge status'), 'pushed');
    const list = host.querySelector<HTMLElement>('[aria-label="Worktree list"]')!;
    list.scrollTop = 52;
    await act(async () => list.dispatchEvent(new Event('scroll', { bubbles: true })));
    unmount();
    await mount();
    await click(button('Review idle worktrees…'));
    expect(field('Worktree merge status').value).toBe('pushed');
    expect(host.querySelector<HTMLElement>('[aria-label="Worktree list"]')!.scrollTop).toBe(52);
    expect(checkbox(0).checked).toBe(true);
    expect(checkbox(2).checked).toBe(false);
    expect(host.querySelector('[role=alertdialog]')).toBeNull();
    await change(field('Worktree merge status'), 'all');
    expect(field('Decision for p4-fleet').value).toBe('pin');
    expect(host.querySelector('[data-worktree-row]')?.getAttribute('data-worktree-row')).toBe(preview.idle[1].root);
    expect(field('Decision for extra').value).toBe('keep');
    await act(async () => useStore.setState({ settings: { ...settings, activeProfileId: other.id } }));
    await click(button('Review idle worktrees…'));
    expect(checkbox(0).checked).toBe(false);
    expect(field('Decision for extra').value).toBe('');
    expect(a.removeWorktrees).not.toHaveBeenCalled();
  });

  it('shows new and changed rows only and clears choices on identity or eligibility change', async () => {
    let inventory = preview;
    api({ scanIdleWorktrees: vi.fn(async () => ({ id: 1, checked: 3, total: 3, preview: inventory })) });
    await mount();
    await click(button('Review idle worktrees…'));
    await change(field('Decision for compact-agents-panel'), 'snooze');
    expect(checkbox(0).disabled).toBe(true);
    expect(readReview(DEFAULT_PROFILE.id).decisions.get(preview.idle[0].root)?.until).toBeGreaterThan(Date.now() + week - 5000);
    await click(checkbox(1));
    await click(button('Mark current scan reviewed'));
    await click(host.querySelector('label input[type=checkbox]')!);
    expect(checkbox(0)).toBeNull();
    expect(checkbox(1)).toBeNull();
    expect(checkbox(2)).not.toBeNull(); // Older daemons cannot establish an unchanged checkout.
    inventory = { ...inventory, idle: [{ ...inventory.idle[1], reviewKey: 'new', reason: 'pushed' }, inventory.idle[2]] };
    await click(button('Scan again'));
    expect(checkbox(1).checked).toBe(false);
    expect(readReview(DEFAULT_PROFILE.id).decisions.size).toBe(0);
  });

  it('brings a snoozed checkout back into the changed list when the snooze ends', async () => {
    vi.useFakeTimers();
    try {
      api();
      await mount();
      await click(button('Review idle worktrees…'));
      await change(field('Decision for compact-agents-panel'), 'snooze');
      await click(button('Mark current scan reviewed'));
      await click(host.querySelector('label input[type=checkbox]')!);
      expect(checkbox(0)).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(week); });
      expect(checkbox(0).disabled).toBe(false);
      expect(checkbox(0).checked).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('discards the confirmation if the profile changes during recheck', async () => {
    let complete!: (value: IdleScanProgress) => void;
    const scan = vi.fn().mockResolvedValueOnce({ id: 1, checked: 3, total: 3, preview })
      .mockResolvedValueOnce(null).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; })).mockResolvedValue(null);
    const a = api({ scanIdleWorktrees: scan });
    await mount();
    await click(button('Review idle worktrees…'));
    await click(checkbox(0));
    await click(button('Review removal…'));
    await click(button('Remove 1 worktree'));
    expect(host.textContent).toContain('Rechecking…');
    const other = { ...DEFAULT_PROFILE, id: 'p_other' };
    const settings = { profiles: [DEFAULT_PROFILE, other], activeProfileId: other.id } as NonNullable<ReturnType<typeof useStore.getState>['settings']>;
    await act(async () => useStore.setState({ settings }));
    await act(async () => complete({ id: 2, checked: 3, total: 3, preview }));
    expect(host.querySelector('[role=alertdialog]')).toBeNull();
    expect(a.removeWorktrees).not.toHaveBeenCalled();
  });

  it.each(['replacement at same path and head', 'no longer idle', 'lost identity', 'reason changed', 'scan failed'])(
    'invalidates confirmation without any removals: %s', async (kind) => {
      let starts = 0;
      const scan = vi.fn(async ({ action }: { action: string }): Promise<IdleScanProgress | null> => {
        if (action === 'cancel') return null;
        if (++starts === 1) return { id: 1, checked: 3, total: 3, preview };
        if (kind === 'scan failed') throw new Error('daemon restarted');
        const [a, b, c] = preview.idle;
        const row = { ...a, ...(kind === 'lost identity' ? { reviewKey: undefined } : kind === 'reason changed' ? { reason: 'merged' as const } : { reviewKey: 'new-instance' }) };
        return { id: 2, checked: 3, total: 3, preview: { ...preview, idle: kind === 'no longer idle' ? [b, c] : [row, b, c] } };
      });
      const a = api({ scanIdleWorktrees: scan });
      await mount();
      await click(button('Review idle worktrees…'));
      await click(checkbox(0));
      await click(checkbox(1));
      await click(button('Review removal…'));
      await click(button('Remove 2 worktrees'));
      expect(a.removeWorktrees).not.toHaveBeenCalled();
      expect(host.querySelector('[role=alertdialog]')).toBeNull();
      expect(host.textContent).toContain(kind === 'scan failed' ? 'Nothing removed.' : 'Worktrees changed during review.');
      if (kind !== 'no longer idle' && kind !== 'scan failed') expect(checkbox(0).checked).toBe(false);
    },
  );

  it('polls measurement snapshots without repeatedly sizing runner images', async () => {
    vi.useFakeTimers();
    try {
      const getStorageUsage = vi.fn().mockResolvedValueOnce({ ...usage(), measuring: true }).mockResolvedValue(usage());
      const a = api({ getStorageUsage });
      await mount();
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(getStorageUsage).toHaveBeenCalledTimes(2);
      expect(a.listRunnerImages).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('removes one at a time with progress, keeps the result on screen, and names any it kept', async () => {
    const pending: (() => void)[] = [];
    const a = api({
      removeWorktrees: vi.fn((targets: RemoveWorktreeTarget[]) => new Promise((resolve) => pending.push(() => {
        const roots = targetRoots(targets);
        resolve(roots[0] === preview.idle[1].root
          ? { removed: [], freed: 0, failed: [{ root: roots[0], error: 'This worktree changed since review.' }] }
          : { removed: roots, freed: 2 * GB, failed: [] });
      }))),
    });
    await mount();
    await click(button('Review idle worktrees…'));
    await click(button('Select all shown'));
    await click(button('Review removal…'));
    await click(button('Remove 3 worktrees'));
    expect(host.textContent).toContain('Removing 1 of 3…');
    expect(host.querySelector('[data-worktree-state="removing"]')).not.toBeNull();
    // Going back while it runs keeps it going, one press from its progress.
    await click(host.querySelector('[data-settings-back]')!);
    expect(host.querySelector('[data-storage-row]')!.closest('[hidden]')).toBeNull();
    expect(host.querySelector('[data-idle-worktrees="removing"]')!.closest('[hidden]')).not.toBeNull();
    await click(button('Removing… See progress'));
    expect(host.querySelector('[data-idle-worktrees="removing"]')!.closest('[hidden]')).toBeNull();
    expect((host.querySelector('[data-storage-refresh]') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { pending.shift()!(); });
    expect(host.textContent).toContain('Removing 2 of 3…');
    expect(host.textContent).toContain('2 GB freed so far');
    await act(async () => { pending.shift()!(); });
    await act(async () => { pending.shift()!(); });
    await act(async () => {});
    expect(a.removeWorktrees.mock.calls).toEqual([
      [[{ root: preview.idle[0].root, expectedReviewKey: 'a-id' }]],
      [[{ root: preview.idle[1].root, expectedReviewKey: 'b-id' }]],
      [[preview.idle[2].root]],
    ]);
    expect(host.textContent).toContain('Removed 2 worktrees, freed 4 GB.');
    expect(host.textContent).toContain("1 worktree couldn't be removed and was kept");
    expect(host.querySelector('[data-worktree-row="/r/.worktrees/p4-fleet"]')!.textContent).toContain('This worktree changed since review.');
    expect(a.getStorageUsage).toHaveBeenLastCalledWith(true);
    await click(button('Done'));
    expect(host.querySelector('[data-idle-worktrees]')).toBeNull();
  });

  it('stops after the worktree it is on when asked', async () => {
    const pending: (() => void)[] = [];
    const a = api({ removeWorktrees: vi.fn((targets: RemoveWorktreeTarget[]) => new Promise((resolve) => pending.push(() => resolve({ removed: targetRoots(targets), freed: GB, failed: [] })))) });
    await mount();
    await click(button('Review idle worktrees…'));
    await click(button('Select all shown'));
    await click(button('Review removal…'));
    await click(button('Remove 3 worktrees'));
    await click(button('Stop'));
    expect(host.textContent).toContain('Stopping after this one…');
    await act(async () => { pending.shift()!(); });
    await act(async () => {});
    expect(a.removeWorktrees).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Removed 1 worktree, freed 1 GB.');
    expect(host.textContent).toContain('Stopped with 2 not removed.');
  });

  it('says so when no worktree is idle', async () => {
    api({ scanIdleWorktrees: vi.fn(async () => ({ id: 1, total: 4, checked: 4, preview: { idle: [], kept: { recent: 4 } } })) });
    await mount();
    await click(button('Review idle worktrees…'));
    expect(host.textContent).toContain('No idle worktrees right now.');
    expect(host.textContent).toContain('All 4 worktrees kept: 4 used in the last 3 days.');
  });

  it('measures again, with runner images and Nekko Cloud, from the refresh icon at the top', async () => {
    const a = api();
    await mount();
    const refresh = host.querySelector('[data-storage-refresh]') as HTMLButtonElement;
    expect(refresh.getAttribute('aria-label')).toBe('Measure again');
    expect(refresh.closest('section')!.querySelector('h2')!.parentElement!.contains(refresh)).toBe(true);
    a.getStorageUsage.mockClear(); a.listRunnerImages.mockClear(); a.cloudStatus.mockClear();
    await click(refresh);
    expect(a.getStorageUsage).toHaveBeenCalledWith(true);
    expect(a.listRunnerImages).toHaveBeenCalled();
    expect(a.cloudStatus).toHaveBeenCalled();
  });

  it('lists runner images and removes a leftover only after its own confirmation', async () => {
    const a = api();
    await mount();
    await click(button('Review images…'));
    const inUse = host.querySelector('[data-runner-image="images/default"]')!;
    expect(inUse.textContent).toContain('In use');
    expect(inUse.querySelector('button')).toBeNull();
    await click(host.querySelector('[data-runner-image="old-image-tart-2026-10-29"] button')!);
    expect(host.textContent).toContain('Remove old-image-tart-2026-10-29? Frees 76 GB.');
    expect(a.removeRunnerImage).not.toHaveBeenCalled();
    await click(button('Remove permanently'));
    expect(a.removeRunnerImage).toHaveBeenCalledWith('old-image-tart-2026-10-29');
  });

  it('clears caches on a second press, and takes the question back when you look away', async () => {
    const a = api();
    await mount();
    await click(button('Clear'));
    expect(button('Clear 1.9 GB?')).toBeTruthy();
    expect(row('caches').textContent).toContain('You stay signed in.');
    await act(async () => { button('Clear 1.9 GB?').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(button('Clear 1.9 GB?')).toBeUndefined();
    expect(a.clearAppCaches).not.toHaveBeenCalled();
    await click(button('Clear'));
    await click(button('Clear 1.9 GB?'));
    expect(a.clearAppCaches).toHaveBeenCalledTimes(1);
    expect(a.getStorageUsage).toHaveBeenLastCalledWith(true);
  });

  it('warns on the banner only when the disk is nearly full', async () => {
    api();
    await mount();
    expect(banner().dataset.tone).toBe('full');
    unmount();
    api({ getStorageUsage: vi.fn(async () => ({ ...usage(), disk: { total: 1e12, free: 212 * GB } })) });
    await mount();
    expect(banner().dataset.tone).toBe('disk');
    expect(banner().textContent).not.toContain('Almost full');
  });

  it('splits Nekko Cloud storage by kind and never offers it as freeing local space', async () => {
    api();
    await mount();
    const c = host.querySelector('[data-storage-cloud]')!;
    expect(c.textContent).toContain('of 5 GB · Pro');
    expect(c.textContent).toContain('Synced chats 1.6 GB');
    expect(c.textContent).toContain('Library files 922 MB');
    expect(c.textContent).toContain('Kept revisions 307 MB');
    expect(c.textContent).toContain('Shares 80 MB');
    expect(c.textContent).toContain('your files stay on');
  });

  it('warns when Nekko Cloud is almost full', async () => {
    api({ cloudStatus: vi.fn(async () => cloud('pro', 4.9 * 2 ** 30, { chats: 4.9 * 2 ** 30, library: 0, revisions: 0, shares: 0 })) });
    await mount();
    expect(host.querySelector('[data-storage-cloud]')!.textContent).toContain('Almost full. New and changed files stop syncing at 5 GB.');
  });

  it('shows one line and no bar without a plan that syncs', async () => {
    api({ cloudStatus: vi.fn(async () => cloud('free', 0)) });
    await mount();
    const c = host.querySelector('[data-storage-cloud]')!;
    expect(c.textContent).toContain('Nekko Cloud keeps a synced, encrypted copy of your chats and Library on Pro and Enterprise.');
    expect(c.querySelector('[data-storage-bar]')).toBeNull();
  });
});

describe('Settings → Storage, Developer tools', () => {
  const docker = (over: Record<string, unknown> = {}) => ({
    id: 'docker' as const,
    bytes: 97.7 * GB,
    detail: {
      running: true,
      live: { images: { bytes: 9.4 * GB, reclaimable: 9.3 * GB, count: 2 }, volumes: { bytes: 3.4 * GB, reclaimable: 3.4 * GB, count: 11 }, buildCache: { bytes: 0, reclaimable: 0, count: 0 } },
      liveBytes: 12.8 * GB,
      diskImageBytes: 97.7 * GB,
      canCompact: true,
      compactEstimate: 84.9 * GB,
      ...over,
    },
  });
  const devTools = (tools: unknown[]) => vi.fn(async () => ({ tools, measuredAt: Date.now() }));
  const dialog = () => host.querySelector('[role=alertdialog]') as HTMLElement | null;

  it('is left out when the host cannot measure it, or there is nothing to show', async () => {
    api();
    await mount();
    expect(host.querySelector('[data-storage-devtools]')).toBeNull();
    unmount();
    api({ listDevTools: devTools([]) });
    await mount();
    expect(host.querySelector('[data-storage-devtools]')).toBeNull();
  });

  it('shows Docker against its disk image and compacts only after confirming', async () => {
    const compactDocker = vi.fn(async () => ({ freed: 94.7 * GB }));
    const listDevTools = devTools([docker()]);
    api({ listDevTools, compactDocker });
    await mount();
    expect(row('docker').textContent).toContain('Holds 13 GB of images, containers and volumes · its disk image takes 98 GB');
    // Not Nekko's data: never in the Nekko rows.
    expect(rowIds().slice(0, 6)).not.toContain('docker');
    await click(button('Compact…'));
    expect(dialog()?.textContent).toContain('Frees about 85 GB');
    expect(dialog()?.textContent).toContain('Windows asks for permission');
    expect(compactDocker).not.toHaveBeenCalled();
    await click(button('Compact'));
    expect(compactDocker).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    expect(listDevTools).toHaveBeenLastCalledWith(true);
  });

  it('removes one kind of unused Docker data at a time, warning about volumes', async () => {
    const pruneDocker = vi.fn(async () => ({ freed: 3.4 * GB }));
    api({ listDevTools: devTools([docker({ canCompact: false, compactEstimate: null })]), pruneDocker });
    await mount();
    expect(button('Compact…')).toBeUndefined();
    await click(button('Review…'));
    const parts = [...host.querySelectorAll('[data-docker-part]')].map((p) => p.getAttribute('data-docker-part'));
    // An empty build cache isn't shown at all.
    expect(parts).toEqual(['images', 'volumes']);
    await click(host.querySelector('[data-docker-part="volumes"] button')!);
    expect(dialog()?.textContent).toContain('Volumes can hold databases and model files');
    await click(button('Remove permanently'));
    expect(pruneDocker).toHaveBeenCalledWith('volumes');
  });

  it('asks Docker to start when it is not running, and offers nothing to remove', async () => {
    api({ listDevTools: devTools([docker({ running: false, live: null, liveBytes: null, canCompact: false, compactEstimate: null })]) });
    await mount();
    expect(row('docker').textContent).toContain('Start Docker to see what it holds');
    expect(button('Review…')).toBeUndefined();
  });

  it("cleans a package cache with the tool's own command, and not when the tool is missing", async () => {
    const cleanDevTool = vi.fn(async () => ({ freed: 4.2 * GB }));
    api({
      listDevTools: devTools([
        { id: 'npm', bytes: 4.3 * GB, path: 'C:/L/npm-cache', canClean: true },
        { id: 'uv', bytes: 7 * GB, path: 'C:/L/uv/cache', canClean: false },
      ]),
      cleanDevTool,
    });
    await mount();
    expect(row('uv').querySelector('button')).toBeNull();
    await click(row('npm').querySelector('button')!);
    expect(dialog()?.textContent).toContain('Runs npm cache clean --force.');
    await click(button('Cancel'));
    expect(cleanDevTool).not.toHaveBeenCalled();
    await click(row('npm').querySelector('button')!);
    await click(button('Clean'));
    expect(cleanDevTool).toHaveBeenCalledWith('npm');
  });
});

describe('Settings → Storage, Made by agents outside Nekko', () => {
  const item = (over: Record<string, unknown> = {}) => ({
    kind: 'folder', name: 'C:\\Users\\me\\AppData\\Local\\Temp\\ios-next-up', bytes: 4.1 * GB, created: false, inUse: false, reason: null, removable: true,
    chats: [{ id: 's_ios', title: 'iOS next up', lastActive: Date.UTC(2026, 11, 1) }],
    ...over,
  });
  const listing = (items: unknown[], over: Record<string, unknown> = {}) => vi.fn(async () => ({ items, dockerChecked: true, chatsRead: 206, measuredAt: Date.now(), ...over }));
  const section = () => host.querySelector('[data-storage-agent-items]') as HTMLElement | null;
  const agentRow = (name: string) => host.querySelector(`[data-agent-item="${CSS.escape(name)}"]`) as HTMLElement;
  const dialog = () => host.querySelector('[role=alertdialog]') as HTMLElement | null;

  it('reads chats only after being asked once, then on every visit', async () => {
    const listAgentItems = listing([item()]);
    api({ listAgentItems });
    await mount();
    expect(section()?.textContent).toContain('Look through chats');
    expect(listAgentItems).not.toHaveBeenCalled();
    await click(button('Look through chats'));
    expect(listAgentItems).toHaveBeenCalledTimes(1);
    expect(section()?.textContent).toContain('1 item from 206 chats · 4.1 GB not in use can be removed');
    unmount();
    await mount();
    expect(listAgentItems).toHaveBeenCalledTimes(2);
    expect(button('Look through chats')).toBeUndefined();
  });

  it('says which chat made or used each item and opens that chat', async () => {
    localStorage.setItem('nekko.storage.agentItemsLooked', '1');
    const openChatPane = vi.fn();
    useStore.setState({ openChatPane, setView: vi.fn() } as never);
    api({
      listAgentItems: listing([
        item(),
        item({ kind: 'volume', name: 'nekko-swift-cache', bytes: 618e6, created: true, inUse: true, reason: 'recent-chat', removable: false, chats: [{ id: 's_a', title: 'Swift tests', lastActive: 2 }, { id: 's_b', title: '', lastActive: 1 }] }),
        item({ name: 'C:\\code\\tool', created: true, removable: false, chats: [{ id: 's_gone', title: '', lastActive: 0 }] }),
      ]),
    });
    await mount();
    expect(agentRow('nekko-swift-cache').textContent).toContain('Docker volume · Made by Swift tests and 1 other chat · In use: its chat ran this week');
    expect(agentRow('nekko-swift-cache').textContent).not.toContain('Remove');
    expect(agentRow('C:\\code\\tool').textContent).toContain('Made by a deleted chat · Not in use · only shown, since it may be your own project');
    expect(agentRow('C:\\code\\tool').querySelector('button')).toBeNull();
    await click(button('iOS next up'));
    expect(openChatPane).toHaveBeenCalledWith('s_ios');
  });

  it('removes one unused item only after confirming, then looks again', async () => {
    localStorage.setItem('nekko.storage.agentItemsLooked', '1');
    const removeAgentItem = vi.fn(async () => ({ freed: 4.1 * GB }));
    const listAgentItems = listing([item()]);
    api({ listAgentItems, removeAgentItem });
    await mount();
    await click(button('Remove…'));
    expect(dialog()?.textContent).toContain('Remove ios-next-up? Frees 4.1 GB.');
    expect(dialog()?.textContent).toContain("Nothing has written to it in 3 days. This can't be undone.");
    await click(button('Cancel'));
    expect(removeAgentItem).not.toHaveBeenCalled();
    await click(button('Remove…'));
    await click(button('Remove permanently'));
    expect(removeAgentItem).toHaveBeenCalledWith({ kind: 'folder', name: item().name });
    expect(listAgentItems).toHaveBeenCalledTimes(2);
  });

  it('shows the largest twelve until asked for all, and says when Docker was not checked', async () => {
    localStorage.setItem('nekko.storage.agentItemsLooked', '1');
    api({ listAgentItems: listing(Array.from({ length: 15 }, (_, i) => item({ name: `C:\\T\\x${i}` })), { dockerChecked: false }) });
    await mount();
    expect(host.querySelectorAll('[data-agent-item]')).toHaveLength(12);
    expect(section()?.textContent).toContain('start Docker to check its data');
    await click(button('Show all 15'));
    expect(host.querySelectorAll('[data-agent-item]')).toHaveLength(15);
  });

  it('is left out where the host cannot read chat logs', async () => {
    api();
    await mount();
    expect(section()).toBeNull();
  });
});

describe('Settings → Storage, Suggestions (#5402)', () => {
  const ids = () => [...host.querySelectorAll('[data-finding]')].map((f) => f.getAttribute('data-finding'));
  const suggestion = (id: string) => host.querySelector(`[data-finding="${id}"] button`) as HTMLButtonElement;

  it("lists what the page measured as suggestions, largest first, each leading to what it is about", async () => {
    const listAgentItems = vi.fn(async () => ({ items: [], dockerChecked: true, chatsRead: 3, measuredAt: 0 }));
    api({ listAgentItems });
    await mount();
    expect(ids()).toEqual(['worktree-builds', 'runner-images', 'models-disk', 'agent-look']);
    expect(host.querySelector('[data-finding="runner-images"]')?.textContent).toContain('One old CI runner image that no runner uses takes 76 GB.');
    await click(suggestion('runner-images'));
    expect(host.querySelector('[data-runner-image]')).toBeTruthy();
    expect(host.querySelector('[data-storage-suggestions]')!.closest('[hidden]')).not.toBeNull();
    await click(host.querySelector('[data-settings-back]')!);
    expect(host.querySelector('[data-runner-image]')).toBeNull();
    // Looking through chats from a suggestion is the same consent as the section's own button.
    await click(suggestion('agent-look'));
    expect(listAgentItems).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('nekko.storage.agentItemsLooked')).toBe('1');
    expect(ids()).not.toContain('agent-look');
  });

  it('waits for a measurement before suggesting anything', async () => {
    api({ getStorageUsage: vi.fn(async () => ({ ...usage(), measuring: true })) });
    await mount();
    expect(host.querySelector('[data-storage-suggestions]')).toBeNull();
  });
});
