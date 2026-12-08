// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
