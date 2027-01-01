import { describe, expect, it, vi } from 'vitest';
import { createScreenAccess, type ScreenAccessDeps } from './screenAccess.js';

const URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
function setup(over: Partial<ScreenAccessDeps> = {}) {
  let asked = false;
  const d = {
    platform: 'darwin',
    status: vi.fn(() => 'denied'),
    trigger: vi.fn(async () => []),
    asked: () => asked,
    markAsked: vi.fn(() => { asked = true; }),
    broadcast: vi.fn(),
    openUrl: vi.fn(async () => undefined),
    settingsUrl: URL,
    ...over,
  };
  return { d, a: createScreenAccess(d) };
}

describe('Screen Recording, asked in the chat before macOS asks', () => {
  it('is always granted off macOS, and never tells a chat', () => {
    const { d, a } = setup({ platform: 'win32' });
    expect(a.need('chat')).toBe('granted');
    expect(d.broadcast).not.toHaveBeenCalled();
  });
  it('a first need tells the chat to ask, and does not make macOS ask', () => {
    const { d, a } = setup();
    expect(a.need('chat-1')).toBe('ask');
    expect(d.broadcast).toHaveBeenCalledWith({ sessionId: 'chat-1', state: 'ask' });
    expect(d.trigger).not.toHaveBeenCalled();
    expect(d.markAsked).not.toHaveBeenCalled();
  });
  it('Allow makes macOS ask once; after that it opens System Settings', async () => {
    const { d, a } = setup();
    expect(await a.request()).toBe('off');
    expect(d.trigger).toHaveBeenCalledTimes(1);
    expect(d.openUrl).not.toHaveBeenCalled();
    expect(a.need('chat-1')).toBe('off');
    await a.request();
    expect(d.trigger).toHaveBeenCalledTimes(1);
    expect(d.openUrl).toHaveBeenCalledWith(URL);
  });
  it('granted needs nothing: no card, no prompt', async () => {
    const { d, a } = setup({ status: () => 'granted' });
    expect(a.need('chat')).toBe('granted');
    expect(await a.request()).toBe('granted');
    expect(d.broadcast).not.toHaveBeenCalled();
    expect(d.trigger).not.toHaveBeenCalled();
  });
  it('a failed prompt still counts as asked', async () => {
    const { d, a } = setup({ trigger: vi.fn(async () => { throw new Error('Failed to get sources.'); }) });
    expect(await a.request()).toBe('off');
    expect(d.markAsked).toHaveBeenCalled();
  });
});
