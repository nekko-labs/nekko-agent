// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ScreenAccessNeeded, ScreenAccessState } from '../../screenAccess.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let listener: ((n: ScreenAccessNeeded) => void) | null = null;
let current: ScreenAccessState = 'ask';
const bridge = {
  state: vi.fn(async () => current),
  request: vi.fn(async () => current),
  openSettings: vi.fn(async () => undefined),
  onNeeded: vi.fn((cb: (n: ScreenAccessNeeded) => void) => { listener = cb; return () => { listener = null; }; }),
};
(window as unknown as { nekkoChrome: unknown }).nekkoChrome = { screenAccess: bridge };
const { ScreenAccessCard } = await import('./ScreenAccessCard.js');

let root: Root | undefined;
const host = () => document.querySelector('[data-screen-access]');
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)!;
function mount(sessionId = 'chat-1') {
  const el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  act(() => root!.render(<ScreenAccessCard sessionId={sessionId} />));
}
beforeEach(() => { current = 'ask'; vi.clearAllMocks(); });
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; vi.useRealTimers(); });

describe('Screen Recording card', () => {
  it('shows nothing until this chat needs it, and ignores other chats', () => {
    mount();
    expect(host()).toBeNull();
    act(() => listener!({ sessionId: 'other', state: 'ask' }));
    expect(host()).toBeNull();
    act(() => listener!({ sessionId: 'chat-1', state: 'ask' }));
    expect(host()?.getAttribute('data-screen-access')).toBe('ask');
    expect(host()?.textContent).toContain('macOS calls this Screen Recording and will ask you next');
  });
  it('Allow is what makes macOS ask, then it waits for the switch', async () => {
    vi.useFakeTimers();
    mount();
    act(() => listener!({ sessionId: 'chat-1', state: 'ask' }));
    expect(bridge.request).not.toHaveBeenCalled();
    await act(async () => { button('Allow').click(); });
    expect(bridge.request).toHaveBeenCalledTimes(1);
    expect(host()?.getAttribute('data-screen-access')).toBe('waiting');
    current = 'granted';
    await act(async () => { vi.advanceTimersByTime(1600); });
    expect(host()?.getAttribute('data-screen-access')).toBe('on');
    expect(host()?.textContent).toContain('Ask the agent to try again');
  });
  it('after a no, offers System Settings instead of Allow', async () => {
    mount();
    act(() => listener!({ sessionId: 'chat-1', state: 'off' }));
    expect([...document.querySelectorAll('button')].some((b) => b.textContent === 'Allow')).toBe(false);
    await act(async () => { button('Open System Settings').click(); });
    expect(bridge.openSettings).toHaveBeenCalled();
  });
  it('Not now closes it', () => {
    mount();
    act(() => listener!({ sessionId: 'chat-1', state: 'ask' }));
    act(() => button('Not now').click());
    expect(host()).toBeNull();
  });
});
