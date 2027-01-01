// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Session } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { __resetSessionCache, putCachedSession } from '../sessionCache.js';
import { ChatPane } from './ChatPane.js';
import { keepWindow, windowKey } from '../windowKeys.js';
import { seedHostDraft } from '../hostDraft.js';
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

const blank = (id: string, extra: Partial<Session> = {}): Session => ({ id, title: 'New chat', createdAt: 0, updatedAt: 1, providerId: 'p', modelId: 'm', messages: [], ...extra }) as Session;

let root: Root | undefined;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = undefined; __resetSessionCache(); __resetLiveRuns(); });

describe('a blank chat moved to another computer', () => {
  it('stays the same window: greeting, message box and draft are kept, only the chat behind changes', async () => {
    const chats: Record<string, Session> = { here: blank('here'), 'desk:there': blank('desk:there', { providerId: 'q', modelId: 'n', createdAt: 5 }) };
    const calls: string[] = [];
    (window as unknown as { nekko: unknown }).nekko = new Proxy({
      getSession: async (id: string) => structuredClone(chats[id]),
      getComposerDraft: async (id: string) => (id === 'here' ? { revision: '1', draft: { text: 'half a thought', images: [], videos: [] } } : { revision: '9', draft: { text: 'half a thought', images: [], videos: [] } }),
      listModels: async (p: string) => { calls.push(p); return [{ id: p === 'q' ? 'n' : 'm', name: 'x', providerId: p }]; },
      listAgentWatches: async () => [],
      getGitStatus: async () => ({ repo: false }),
    } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : (k.startsWith('on') ? () => () => {} : async () => null)) });
    const provider = (id: string) => ({ id, name: id, kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1', enabled: true });
    useStore.setState({ providers: [provider('p')] as never, computers: [{ id: 'desk', name: 'Desk', state: 'online', read: true, change: true }] as never, computerCatalogs: { desk: { providers: [provider('q')], workspaces: [] } } as never, sessions: [] });
    putCachedSession(chats.here);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const show = (id: string) => act(async () => { root!.render(<ChatPane key={windowKey(id)} sessionId={id} commandCenter cleanStart />); });
    await show('here');
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    const greeting = host.querySelector('[data-clean-start-greeting]')!;
    const pane = host.querySelector('[data-session-id]')!;
    const box = host.querySelector('.composer')!;
    expect(greeting).toBeTruthy();
    expect(host.textContent).toContain('half a thought');
    const words = greeting.textContent;

    // What moveBlankChat does before the wall swaps the chat.
    putCachedSession(chats['desk:there']);
    seedHostDraft('desk:there', '9', { text: 'half a thought', images: [], videos: [] });
    keepWindow('here', 'desk:there');
    await show('desk:there');
    // No wait: the very first paint already has everything.
    expect(host.querySelector('[data-session-id]')).toBe(pane);
    expect(pane.getAttribute('data-session-id')).toBe('desk:there');
    expect(host.querySelector('[data-clean-start-greeting]')).toBe(greeting);
    expect(greeting.textContent).toBe(words);
    expect(host.querySelector('.composer')).toBe(box);
    expect(box.textContent).toContain('half a thought');
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    // The models are the other computer's.
    expect(calls.at(-1)).toBe('q');
    expect(box.textContent).toContain('half a thought');
    host.remove();
  });

  it('opens any other chat in a window of its own', () => {
    keepWindow('a', 'b');
    keepWindow('b', 'c');
    expect(windowKey('c')).toBe('a');
    expect(windowKey('b')).toBe('b');
    expect(windowKey('d')).toBe('d');
  });
});
