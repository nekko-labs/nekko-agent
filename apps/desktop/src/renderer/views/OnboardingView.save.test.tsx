// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AppSettings } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { OnboardingView } from './OnboardingView.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('setup when its answers cannot be saved', () => {
  let root: Root | undefined;
  let host: HTMLDivElement;
  let failing = true;
  const updateSettings = vi.fn(async (patch: Partial<AppSettings>) => {
    if (failing) throw new Error('disk full');
    return { ...useStore.getState().settings, ...patch } as AppSettings;
  });
  const onCovers = vi.fn();
  const open = (step?: string) => {
    useStore.setState({ settings: { theme: 'dark', providers: [], onboarding: step ? { version: 1, step } : undefined } as unknown as AppSettings, onboardingOpen: true } as never);
    act(() => root!.render(<OnboardingView onCovers={onCovers} />));
  };
  const press = (label: RegExp) => act(async () => {
    [...host.querySelectorAll('button')].find((b) => label.test(b.textContent ?? ''))!.click();
  });
  const problem = () => host.querySelector('[data-setup-error]')?.textContent;
  const page = () => host.querySelector('section')!.getAttribute('aria-label');

  beforeEach(() => {
    failing = true;
    updateSettings.mockClear(); onCovers.mockClear();
    // Every other call the pages make answers nothing.
    (window as unknown as { nekko: unknown }).nekko = new Proxy({ updateSettings }, {
      get: (t, k) => (k in t ? t[k as keyof typeof t] : String(k).startsWith('on') ? () => () => {} : async () => undefined),
    });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root?.unmount()); host.remove(); root = undefined; });

  it('stays on Hello, says so, and moves on when the next try saves', async () => {
    open();
    await press(/Let’s go/);
    expect(problem()).toBe('Nekko couldn’t save your setup. Try again.');
    expect(host.querySelector('[data-setup-error]')!.getAttribute('role')).toBe('alert');
    expect(page()).toBe('Hello');
    failing = false;
    await press(/Let’s go/);
    expect(problem()).toBeUndefined();
    expect(page()).not.toBe('Hello');
  });

  it('keeps the last page open instead of finishing when Done cannot be saved', async () => {
    open('look');
    await press(/^Done$|Start|Finish/);
    expect(problem()).toBe('Nekko couldn’t save your setup. Try again.');
    expect(useStore.getState().onboardingOpen).toBe(true);
  });

  it('tells the app it is covered while it is up, and not after', () => {
    open();
    expect(onCovers).toHaveBeenLastCalledWith(true);
    act(() => root!.render(<div />));
    expect(onCovers).toHaveBeenLastCalledWith(false);
  });
});
