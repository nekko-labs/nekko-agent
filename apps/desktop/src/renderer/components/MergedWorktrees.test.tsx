// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { IdlePreview } from '@nekko-agent/shared';
import { MergedWorktreeSettings } from './MergedWorktrees.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; });

const preview: IdlePreview = {
  idle: [{ root: 'C:/code/app/.worktrees/header', branch: 'feat/header', head: 'a'.repeat(40), bytes: 2e9, reason: 'merged' }],
  kept: { recent: 3, linked: 1 },
};
const mount = async (value: Parameters<typeof MergedWorktreeSettings>[0]['value'], scan = vi.fn(async () => ({ id: 0, total: 5, checked: 5, preview }))) => {
  (window as unknown as { nekko: unknown }).nekko = { scanIdleWorktrees: scan };
  const onChange = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(<MergedWorktreeSettings value={value} onChange={onChange} />));
  return { host, onChange, scan };
};
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
const include = (host: HTMLElement) => host.querySelector('[aria-label="Include worktrees agents made themselves"]');
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text);

describe('cleaning up worktrees agents made', () => {
  it('is off until its first list has been seen and confirmed', async () => {
    const { host, onChange, scan } = await mount({ mode: 'worktree' });
    expect(scan).not.toHaveBeenCalled();
    await click(include(host));
    expect(scan).toHaveBeenCalledWith({ action: 'merged' });
    expect(onChange).not.toHaveBeenCalled();
    expect(host.textContent).toContain('header');
    expect(host.textContent).toContain('3 used in the last day');
    expect(host.textContent).toContain('1 linked to folders outside them');
    await click(button(host, 'Turn on'));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ mode: 'worktree', removeMergedOutside: true });
  });
  it('changes nothing when cancelled, or when the check fails', async () => {
    const { host, onChange } = await mount({}, vi.fn(async () => { throw new Error('offline'); }));
    await click(include(host));
    expect(host.textContent).toContain('offline');
    expect(button(host, 'Turn on')).toBeUndefined();
    await click(button(host, 'Cancel'));
    expect(host.querySelector('[data-first-cleanup]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
  it('turns off at once, and goes away with the setting above it', async () => {
    const on = await mount({ removeMergedOutside: true });
    await click(include(on.host));
    expect(on.onChange).toHaveBeenCalledWith({ removeMergedOutside: false });
    act(() => root!.unmount());
    expect(include((await mount({ removeMerged: false, removeMergedOutside: true })).host)).toBeNull();
  });
});
