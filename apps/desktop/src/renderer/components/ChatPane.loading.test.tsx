// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Session } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { __resetSessionCache, putCachedSession } from '../sessionCache.js';
import { ChatPane } from './ChatPane.js';
import { __resetLiveRuns } from '../liveRuns.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no layout: stand-ins for what the pane measures with.
class Observer { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', Observer);
vi.stubGlobal('IntersectionObserver', Observer);
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
(SVGElement.prototype as unknown as Record<string, unknown>).pauseAnimations ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).unpauseAnimations ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).getCurrentTime ??= () => 0;
(SVGElement.prototype as unknown as Record<string, unknown>).setCurrentTime ??= () => {};
Element.prototype.scrollTo ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
// jsdom has no canvas: canvas-drawn decoration has nothing to draw on.
HTMLCanvasElement.prototype.getContext = (() => null) as never;

const session = (): Session => ({
  id: 'chat-1', title: 'Chat', createdAt: 0, updatedAt: 1, providerId: 'p', modelId: 'm',
  messages: [{ id: 'u1', role: 'user', content: 'hi', createdAt: 0 }, { id: 'a1', role: 'assistant', content: 'hello there', createdAt: 0 }],
}) as Session;

const earlierPage = vi.fn(async (_id: string, _before: string): Promise<Session | null> => null);

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = undefined; __resetSessionCache(); __resetLiveRuns(); });

/** Mount a pane whose transcript arrives when `answer` is called. */
async function mountPane(sessionId = 'chat-1', computers: unknown[] = []) {
  let answer!: (s: Session | null) => void;
  const response = new Promise<Session | null>((resolve) => { answer = resolve; });
  const getSession = vi.fn((_id: string) => response);
  const bridge = new Proxy({
    getSession,
    getSessionPage: (id: string, before?: string | null) => (before ? earlierPage(id, before) : getSession(id)),
    onAgentEvent: () => () => {},
    onRunOrphaned: () => () => {},
    listSessionSummaries: async () => [],
    listAgentWatches: async () => [],
    getGitStatus: async () => ({ repo: false }),
  } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : (k.startsWith('on') ? () => () => {} : async () => null)) });
  (window as unknown as { nekko: unknown }).nekko = bridge;
  useStore.setState({ providers: [{ id: 'p', name: 'Local', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1', enabled: true }] as never, models: [{ id: 'm', name: 'm', providerId: 'p' }] as never, sessions: [], computers: computers as never });
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => { root!.render(<ChatPane sessionId={sessionId} />); });
  const settle = (s: Session | null) => act(async () => {
    // The pane requests the transcript after paint. Don't reply before it asks.
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledWith(sessionId), { interval: 10 });
    answer(s);
  });
  return { settle, getSession };
}

const skeleton = () => host.querySelector('[aria-label="Loading this chat"]');

describe('a chat loading its messages', () => {
  it('shows a transcript skeleton until the messages arrive, then the messages', async () => {
    const { settle } = await mountPane();
    expect(skeleton()).not.toBeNull();
    expect(host.textContent).not.toContain('hello there');
    await settle(session());
    expect(skeleton()).toBeNull();
    expect(host.textContent).toContain('hello there');
  });

  it('paints a cached chat at once, with no skeleton', async () => {
    putCachedSession(session());
    await mountPane();
    expect(skeleton()).toBeNull();
    expect(host.textContent).toContain('hello there');
  });

  it('drops the skeleton when the host no longer has the chat', async () => {
    const { settle } = await mountPane();
    expect(skeleton()).not.toBeNull();
    await settle(null);
    expect(skeleton()).toBeNull();
  });

  it("says the chat waits for its computer, rather than a skeleton that never resolves, when that computer is offline", async () => {
    await mountPane('@mac2:chat-1', [{ id: 'mac2', name: 'gomi', state: 'offline', route: null, read: true, change: true }]);
    expect(skeleton()).toBeNull();
    expect(host.querySelector('[data-chat-away]')?.textContent).toContain('once gomi is back online');
  });

  it("says how many older messages of a connected computer's long chat are only there", async () => {
    const { settle } = await mountPane('@mac2:chat-1', [{ id: 'mac2', name: 'gomi', state: 'online', route: null, read: true, change: true }]);
    await settle({ ...session(), id: '@mac2:chat-1', omittedMessages: 700 });
    expect(host.querySelector('[data-earlier-messages]')?.textContent).toBe('700 earlier messages are only on gomi.');
  });

  it("loads the older messages of a connected computer's chat above the newest, and offers again when that fails", async () => {
    earlierPage.mockRejectedValueOnce(new Error('Connection lost.'));
    const { settle, getSession } = await mountPane('@mac2:chat-1', [{ id: 'mac2', name: 'gomi', state: 'online', route: null, read: true, change: true }]);
    await settle({ ...session(), id: '@mac2:chat-1', omittedMessages: 2, earlierPages: true });
    const line = () => host.querySelector('[data-earlier-messages]');
    const load = () => act(async () => { line()!.querySelector('button')!.click(); });
    expect(line()?.textContent).toBe('Load earlier messages');
    await load();
    expect(line()?.textContent).toBe("Couldn't load earlier messages. Try again");
    earlierPage.mockResolvedValueOnce({ id: '@mac2:chat-1', messages: [
      { id: 'u0', role: 'user', content: 'the first question', createdAt: 0 }, { id: 'a0', role: 'assistant', content: 'the first answer', createdAt: 0 },
    ] } as unknown as Session);
    await load();
    expect(earlierPage).toHaveBeenLastCalledWith('@mac2:chat-1', 'u1');
    expect(line()).toBeNull();
    expect(host.textContent).toMatch(/the first question.*the first answer.*hello there/s);
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  it("shows an offline computer's chat from its saved copy, saying so (#5097)", async () => {
    const { settle } = await mountPane('@mac2:chat-1', [{ id: 'mac2', name: 'gomi', state: 'offline', route: null, read: true, change: true }]);
    await settle({ ...session(), id: '@mac2:chat-1', savedCopy: { at: Date.now() } });
    expect(host.textContent).toContain('hello there');
    expect(host.querySelector('[data-chat-away]')).toBeNull();
    expect(host.querySelector('[data-saved-copy]')?.textContent).toMatch(/^Saved copy from .*\. It updates when gomi is back\.$/);
  });

  it('keeps the skeleton while its computer is still connecting', async () => {
    await mountPane('@mac2:chat-1', [{ id: 'mac2', name: 'gomi', state: 'connecting', route: null, read: true, change: true }]);
    expect(skeleton()).not.toBeNull();
    expect(host.querySelector('[data-chat-away]')).toBeNull();
  });
});
