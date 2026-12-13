// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CloudStatus, IdlePreview, RunnerImage, StorageUsage } from '@nekko-agent/shared';
import { StorageSettings, formatBytes } from './StorageSettings.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
// jsdom has no SMIL clock; the refresh icon's motion pauses it on mount.
for (const m of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime']) (SVGElement.prototype as unknown as Record<string, unknown>)[m] ??= () => {};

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

const preview: IdlePreview = {
  idle: [
    { root: '/r/.worktrees/compact-agents-panel', projectName: 'nekko-agent', branch: 'compact-agents-panel', head: 'aaaaaaa1', bytes: 2 * GB, reason: 'pushed' },
    { root: '/r/.worktrees/p4-fleet', projectName: 'nekko-agent', branch: 'feat/p4-fleet', head: 'bbbbbbb2', bytes: 1 * GB, reason: 'merged' },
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
afterEach(() => { act(() => root?.unmount()); root = undefined; host?.remove(); });

function api(over: Record<string, unknown> = {}) {
  const a = {
    getStorageUsage: vi.fn(async () => usage()),
    listRunnerImages: vi.fn(async () => images),
    scanIdleWorktrees: vi.fn(async () => ({ id: 1, total: 6, checked: 6, preview })),
    removeWorktrees: vi.fn(async (roots: string[]) => ({ removed: roots, freed: 3 * GB, failed: [] })),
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
const row = (id: string) => host.querySelector(`[data-storage-row="${id}"]`) as HTMLElement;
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;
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
    expect(host.textContent).toContain('14 GB free of 2 TB');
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
    expect(host.textContent).toContain('Nekko 370 GB');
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
    await click(button('Remove idle worktrees…'));
    expect(host.textContent).toContain('Remove 3 idle worktrees? Frees about 3 GB.');
    expect(host.textContent).toContain('3 of 3 selected · 3 GB');
    expect(host.textContent).toContain('feat/p4-fleet · PR merged');
    expect(host.textContent).toContain('detached at 8c1e0a2');
    expect(host.textContent).toContain('3 kept');
    expect(host.textContent).toContain('2 used in the last 3 days · 1 with uncommitted changes');
    await click(button('Deselect all'));
    expect(host.textContent).toContain('0 of 3 selected');
    expect(button('Remove 0 worktrees').disabled).toBe(true);
    await click(button('Select all'));
    await click(host.querySelector('input[data-worktree="/r/.worktrees/p4-fleet"]')!);
    expect(host.textContent).toContain('2 of 3 selected · 2 GB');
    await click(button('Remove 2 worktrees'));
    expect(a.removeWorktrees.mock.calls).toEqual([[['/r/.worktrees/compact-agents-panel']], [['/r/.worktrees/merge-sweep']]]);
    expect(a.getStorageUsage).toHaveBeenLastCalledWith(true);
  });

  it('shows daemon progress and cancels without removing anything', async () => {
    vi.useFakeTimers();
    try {
      const scan = vi.fn().mockResolvedValueOnce({ id: 4, checked: 0, total: null })
        .mockResolvedValueOnce({ id: 4, checked: 37, total: 200 }).mockResolvedValue(null);
      const a = api({ scanIdleWorktrees: scan });
      await mount();
      await click(button('Remove idle worktrees…'));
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

  it('cancels a scan that starts after its preview was hidden', async () => {
    let finish!: (status: { id: number; checked: number; total: null }) => void;
    const scan = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(null);
    api({ scanIdleWorktrees: scan });
    await mount();
    await click(button('Remove idle worktrees…'));
    await click(button('Hide'));
    await act(async () => { finish({ id: 4, checked: 0, total: null }); });
    expect(scan.mock.calls).toEqual([[{ action: 'start' }], [{ action: 'cancel', id: 4 }]]);
    expect(host.querySelector('[role=progressbar]')).toBeNull();
  });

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
    const pending: ((v: unknown) => void)[] = [];
    const a = api({
      removeWorktrees: vi.fn((roots: string[]) => new Promise((resolve) => pending.push(() => resolve(
        roots[0].endsWith('p4-fleet')
          ? { removed: [], freed: 0, failed: [{ root: roots[0], error: 'It has uncommitted changes.' }] }
          : { removed: roots, freed: 2 * GB, failed: [] },
      )))),
    });
    await mount();
    await click(button('Remove idle worktrees…'));
    await click(button('Remove 3 worktrees'));
    expect(host.textContent).toContain('Removing 1 of 3…');
    expect(host.querySelector('[data-worktree-state="removing"]')).not.toBeNull();
    expect(button('Hide').disabled).toBe(true);
    expect((host.querySelector('[data-storage-refresh]') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { pending.shift()!(undefined); });
    expect(host.textContent).toContain('Removing 2 of 3…');
    expect(host.textContent).toContain('2 GB freed so far');
    await act(async () => { pending.shift()!(undefined); });
    await act(async () => { pending.shift()!(undefined); });
    await act(async () => {});
    expect(host.textContent).toContain('Removed 2 worktrees, freed 4 GB.');
    expect(host.textContent).toContain("1 worktree couldn't be removed and was kept");
    expect(host.querySelector('[data-worktree-row="/r/.worktrees/p4-fleet"]')!.textContent).toContain('It has uncommitted changes.');
    expect(a.getStorageUsage).toHaveBeenLastCalledWith(true);
    await click(button('Done'));
    expect(host.querySelector('[data-idle-worktrees]')).toBeNull();
  });

  it('stops after the worktree it is on when asked', async () => {
    const pending: (() => void)[] = [];
    const a = api({ removeWorktrees: vi.fn((roots: string[]) => new Promise((resolve) => pending.push(() => resolve({ removed: roots, freed: GB, failed: [] })))) });
    await mount();
    await click(button('Remove idle worktrees…'));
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
    await click(button('Remove idle worktrees…'));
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

  it('confirms before clearing caches', async () => {
    const a = api();
    await mount();
    await click(button('Clear caches…'));
    expect(host.textContent).toContain('Clear 1.9 GB of caches?');
    expect(a.clearAppCaches).not.toHaveBeenCalled();
    await click(button('Clear caches'));
    expect(a.clearAppCaches).toHaveBeenCalled();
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
