// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SurfaceEntry } from '@nekko-agent/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const surface: SurfaceEntry = {
  id: 'com.example.gpu:wall', kind: 'panel', label: 'GPU wall', slots: ['board.pane'], platforms: ['desktop'], entry: 'ui/panel.html',
  from: { plugin: 'com.example.gpu', name: 'GPU kit', version: '1.0.0', level: 'mod', verified: false },
};

let ModFrame: typeof import('./ModFrame.js').ModFrame;
let useStore: typeof import('../store.js').useStore;
let root: Root | undefined;
let host: HTMLDivElement;

beforeAll(async () => {
  // The desktop shell's bridge: frames only load there.
  (window as unknown as { nekkoChrome: object }).nekkoChrome = { platform: 'darwin', titleBarHeight: 0 };
  ({ ModFrame } = await import('./ModFrame.js'));
  ({ useStore } = await import('../store.js'));
});
afterEach(() => { act(() => root?.unmount()); root = undefined; host?.remove(); });

function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<ModFrame surface={surface} />));
  return host.querySelector('iframe');
}

describe('ModFrame', () => {
  it('loads the plugin page sandboxed, with an opaque origin', () => {
    act(() => useStore.setState({ pluginGrants: { 'com.example.gpu': ['hardware:read'] } }));
    const frame = mount()!;
    expect(frame.getAttribute('src')).toBe('nekko-mod://com.example.gpu/ui/panel.html');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('hands the bridge over on the first load only, and disconnects a page that loads again', () => {
    act(() => useStore.setState({ pluginGrants: { 'com.example.gpu': [] } }));
    const frame = mount()!;
    const post = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage: post } });
    act(() => { frame.dispatchEvent(new Event('load')); });
    expect(post).toHaveBeenCalledTimes(1);
    const [msg, target, ports] = post.mock.calls[0];
    expect(msg).toMatchObject({ type: 'nekko-bridge', version: 1 });
    expect(target).toBe('*');
    expect(ports).toHaveLength(1);
    act(() => { frame.dispatchEvent(new Event('load')); });
    expect(post).toHaveBeenCalledTimes(1);
    expect(host.querySelector('iframe')).toBeNull();
    expect(host.textContent).toContain('GPU wall left its page');
  });

  it('loads a new version of the plugin as a new page, with a new bridge (#4342)', () => {
    act(() => useStore.setState({ pluginGrants: { 'com.example.gpu': [] }, pluginContent: { 'com.example.gpu': 'v1' } }));
    const first = mount()!;
    act(() => { first.dispatchEvent(new Event('load')); });
    act(() => useStore.setState({ pluginContent: { 'com.example.gpu': 'v2' } }));
    const second = host.querySelector('iframe')!;
    expect(second).not.toBe(first);
    const post = vi.fn();
    Object.defineProperty(second, 'contentWindow', { configurable: true, value: { postMessage: post } });
    act(() => { second.dispatchEvent(new Event('load')); });
    expect(post).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain('left its page');
  });

  it('waits for the grants, and shows the placeholder without an entry', () => {
    act(() => useStore.setState({ pluginGrants: {} }));
    expect(mount()).toBeNull();
    act(() => root!.render(<ModFrame surface={{ ...surface, entry: undefined }} />));
    expect(host.querySelector('[data-missing-surface="com.example.gpu:wall"]')).not.toBeNull();
  });
});

/** A frame loaded with `props`: its handshake and the port the page holds. */
function loadWith(props: { chatId?: string | null }) {
  act(() => root!.render(<ModFrame surface={surface} {...props} />));
  const frame = host.querySelector('iframe')!;
  const post = vi.fn();
  Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage: post } });
  act(() => { frame.dispatchEvent(new Event('load')); });
  const [msg, , ports] = post.mock.calls[0];
  return { frame, msg: msg as Record<string, unknown>, page: ports[0] as MessagePort };
}
/** Lets the bridge answer what the page asked. */
const settle = () => new Promise((r) => setTimeout(r, 5));

/** A new, empty host for the next frame, so each case starts with a fresh page. */
function fresh() {
  act(() => root?.unmount());
  host?.remove();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
}

describe('ModFrame chat panels (#5069)', () => {
  const nekko: Record<string, ReturnType<typeof vi.fn>> = {};
  beforeEach(() => {
    act(() => useStore.setState({ pluginGrants: { 'com.example.gpu': [] } }));
    for (const k of Object.keys(nekko)) delete nekko[k];
    nekko.pluginChatGet = vi.fn(async () => ({ ok: true, value: 3 }));
    nekko.pluginChatKeys = vi.fn(async () => ({ ok: true, value: ['counter'] }));
    (window as unknown as { nekko: unknown }).nekko = nekko;
    fresh();
  });

  it('tells a chat.footer panel the chat it sits under, and no other panel', () => {
    expect(loadWith({ chatId: 'chatA' }).msg).toMatchObject({ type: 'nekko-bridge', version: 1, chatId: 'chatA' });
    fresh();
    expect(loadWith({}).msg).not.toHaveProperty('chatId');
  });

  it('tells the page when the chat changes, without reloading it', async () => {
    const { frame, page } = loadWith({ chatId: 'chatA' });
    const got: unknown[] = [];
    page.onmessage = (e: MessageEvent) => got.push(e.data);
    act(() => root!.render(<ModFrame surface={surface} chatId="chatB" />));
    expect(host.querySelector('iframe')).toBe(frame);
    await settle();
    expect(got).toContainEqual({ type: 'chat', chatId: 'chatB' });
  });

  it('serves the chat store for the chat the panel sits under', async () => {
    const { page } = loadWith({ chatId: 'chatA' });
    const replies: unknown[] = [];
    page.onmessage = (e: MessageEvent) => replies.push(e.data);
    page.postMessage({ id: 1, method: 'chatStore.get', params: { key: 'counter' } });
    page.postMessage({ id: 2, method: 'chatStore.keys' });
    page.postMessage({ id: 3, method: 'chatStore.get', params: { key: '../escape' } });
    await settle();
    expect(replies).toContainEqual({ id: 1, result: 3 });
    expect(replies).toContainEqual({ id: 2, result: ['counter'] });
    // A bad key names its code; the message stays the generic one.
    expect(replies).toContainEqual({ id: 3, error: { code: 'bad_key', message: 'chatStore.get failed' } });
    expect(nekko.pluginChatGet).toHaveBeenCalledWith('com.example.gpu', 'chatA', 'counter');
    expect(nekko.pluginChatKeys).toHaveBeenCalledWith('com.example.gpu', 'chatA');
    expect(nekko.pluginChatGet).toHaveBeenCalledTimes(1);
  });

  it('passes an engine failure code to the panel, with the same generic message', async () => {
    const { page } = loadWith({ chatId: 'chatA' });
    nekko.pluginChatSet = vi.fn(async () => ({ ok: false, error: 'that value is too large', code: 'too_large' }));
    const replies: unknown[] = [];
    page.onmessage = (e: MessageEvent) => replies.push(e.data);
    page.postMessage({ id: 4, method: 'chatStore.set', params: { key: 'big', value: 'x' } });
    await settle();
    expect(replies).toEqual([{ id: 4, error: { code: 'too_large', message: 'chatStore.set failed' } }]);
  });

  it('gives no chat store to another slot, and refuses it when there is no chat', async () => {
    const other = loadWith({}).page;
    const replies: unknown[] = [];
    other.onmessage = (e: MessageEvent) => replies.push(e.data);
    other.postMessage({ id: 1, method: 'chatStore.get', params: { key: 'counter' } });
    await settle();
    expect(replies).toEqual([{ id: 1, error: { code: 'unknown', message: 'chatStore.get is not available' } }]);
    expect(nekko.pluginChatGet).not.toHaveBeenCalled();

    fresh();
    const noChat = loadWith({ chatId: null }).page;
    const none: unknown[] = [];
    noChat.onmessage = (e: MessageEvent) => none.push(e.data);
    noChat.postMessage({ id: 2, method: 'chatStore.keys' });
    await settle();
    expect(none).toEqual([{ id: 2, error: { code: 'failed', message: 'chatStore.keys failed' } }]);
    expect(nekko.pluginChatKeys).not.toHaveBeenCalled();
  });
});
