// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DiskDropNotice, LowDiskNotice, addSample, dayDrop, noticeState } from './LowDiskNotice.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GB = 1e9;
const HOUR = 3_600_000;

describe('noticeState', () => {
  it('shows under 20 GB free and warns under 5 GB', () => {
    expect(noticeState(20 * GB, null, 0)).toBe('hidden');
    expect(noticeState(19.9 * GB, null, 0)).toBe('low');
    expect(noticeState(5 * GB, null, 0)).toBe('low');
    expect(noticeState(4.9 * GB, null, 0)).toBe('critical');
  });

  it('Not now hides it for a day or until another 5 GB goes, whichever comes first', () => {
    const dismissed = { at: 0, free: 14 * GB };
    expect(noticeState(11 * GB, dismissed, 1 * HOUR)).toBe('hidden');
    expect(noticeState(9 * GB, dismissed, 1 * HOUR)).toBe('low');
    expect(noticeState(14 * GB, dismissed, 25 * HOUR)).toBe('low');
  });

  it('never hides the warning under 5 GB', () => {
    expect(noticeState(4 * GB, { at: 0, free: 4.5 * GB }, 1 * HOUR)).toBe('critical');
  });
});

describe('LowDiskNotice', () => {
  let root: Root | undefined;
  afterEach(() => { act(() => root?.unmount()); root = undefined; localStorage.clear(); });

  async function mount(free: number) {
    (window as unknown as { nekko: unknown }).nekko = { getDiskSpace: vi.fn(async () => ({ total: 2e12, free })) };
    const host = document.createElement('div');
    root = createRoot(host);
    const open = vi.fn();
    await act(async () => { root!.render(<LowDiskNotice openStorage={open} />); });
    await act(async () => {});
    return { host, open };
  }

  it('says how much is free and opens Storage', async () => {
    const { host, open } = await mount(14 * GB);
    expect(host.textContent).toContain('Your disk is almost full: 14 GB free.');
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === "See what's using it")!.click(); });
    expect(open).toHaveBeenCalled();
  });

  it('goes away on Not now and remembers it', async () => {
    const { host } = await mount(14 * GB);
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Not now')!.click(); });
    expect(host.textContent).toBe('');
    expect(JSON.parse(localStorage.getItem('nekko.lowDisk.dismissed')!).free).toBe(14 * GB);
  });

  it('shows nothing with room to spare', async () => {
    const { host } = await mount(200 * GB);
    expect(host.textContent).toBe('');
  });
});

describe('DiskDropNotice (#5402)', () => {
  let root: Root | undefined;
  afterEach(() => { act(() => root?.unmount()); root = undefined; localStorage.clear(); vi.useRealTimers(); });

  it('keeps one reading per 5 minutes for a day, and measures the fall from the day’s most free', () => {
    let s: { at: number; free: number }[] = [];
    s = addSample(s, { at: 0, free: 100 * GB });
    s = addSample(s, { at: 60_000, free: 99 * GB }); // within 5 minutes: replaces the reading, keeps its time
    expect(s).toEqual([{ at: 0, free: 99 * GB }]);
    s = addSample(s, { at: 10 * HOUR, free: 90 * GB });
    s = addSample(s, { at: 20 * HOUR, free: 80 * GB });
    expect(dayDrop(s, 20 * HOUR)).toBe(19 * GB);
    // Space coming back isn't a drop.
    expect(dayDrop([{ at: 0, free: 50 * GB }, { at: HOUR, free: 70 * GB }], HOUR)).toBe(0);
    // Past a day and a margin a reading is dropped; older than a day it no longer counts.
    s = addSample(s, { at: 30 * HOUR, free: 79 * GB });
    expect(s.map((x) => x.at)).toEqual([10 * HOUR, 20 * HOUR, 30 * HOUR]);
    expect(dayDrop(s, 30 * HOUR)).toBe(11 * GB);
    expect(dayDrop(s, 34.5 * HOUR)).toBe(1 * GB);
    expect(dayDrop([{ at: 0, free: 1 }], 0)).toBe(0);
  });

  async function mount(free: number, samples: unknown[]) {
    localStorage.setItem('nekko.disk.samples', JSON.stringify(samples));
    (window as unknown as { nekko: unknown }).nekko = { getDiskSpace: vi.fn(async () => ({ total: 2e12, free })) };
    const host = document.createElement('div');
    root = createRoot(host);
    const open = vi.fn();
    await act(async () => { root!.render(<DiskDropNotice openStorage={open} />); });
    await act(async () => {});
    return { host, open };
  }

  it('says how much was used in a day and opens Storage, then waits a week', async () => {
    const now = Date.now();
    const { host, open } = await mount(150 * GB, [{ at: now - 20 * HOUR, free: 168 * GB }, { at: now - 2 * HOUR, free: 160 * GB }]);
    expect(host.textContent).toContain('Your agents have used 18 GB in the last day. 150 GB is free.');
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'See suggestions')!.click(); });
    expect(open).toHaveBeenCalled();
    expect(host.textContent).toBe('');
    expect(Number(localStorage.getItem('nekko.diskDrop.snoozedUntil'))).toBeGreaterThan(now + 6 * 24 * HOUR);
  });

  it('stays quiet under 15 GB a day, and when the low-disk band already shows', async () => {
    const now = Date.now();
    expect((await mount(150 * GB, [{ at: now - HOUR, free: 160 * GB }])).host.textContent).toBe('');
    act(() => root?.unmount());
    expect((await mount(12 * GB, [{ at: now - HOUR, free: 40 * GB }])).host.textContent).toBe('');
  });
});
