// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SurfaceEntry } from '@nekko-agent/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const from = { plugin: 'com.example.gpu', name: 'GPU kit', version: '1.0.0', level: 'mod' as const, verified: false };
const monitor: SurfaceEntry = { id: 'com.example.gpu:temps', kind: 'monitor', label: 'Temperatures', slots: ['dock.monitors'], platforms: ['desktop'], entry: 'ui/temps.html', from };
const notes: SurfaceEntry = { id: 'com.example.gpu:notes', kind: 'panel', label: 'Notes', slots: ['board.pane', 'settings.section', 'chat.footer'], platforms: ['desktop'], entry: 'ui/notes.html', from };
const page: SurfaceEntry = { id: 'com.example.gpu:page', kind: 'panel', label: 'GPU', slots: ['main', 'board.pane'], platforms: ['desktop'], entry: 'ui/page.html', from };
const wallOnly: SurfaceEntry = { id: 'com.example.gpu:wall', kind: 'panel', label: 'Wall', slots: ['board.pane'], platforms: ['desktop'], entry: 'ui/wall.html', from };

let PluginSlot: typeof import('./PluginSlot.js').PluginSlot;
let useStore: typeof import('../store.js').useStore;
let placements: typeof import('../placements.js');
let root: Root | undefined;
let host: HTMLDivElement;
const update = vi.fn(async (patch: { placements?: object }) => ({ placements: patch.placements }));

beforeAll(async () => {
  (window as unknown as { nekkoChrome: object }).nekkoChrome = { platform: 'darwin', titleBarHeight: 0 };
  (window as unknown as { nekko: object }).nekko = { updateCustomizations: update };
  ({ PluginSlot } = await import('./PluginSlot.js'));
  ({ useStore } = await import('../store.js'));
  placements = await import('../placements.js');
});
afterEach(() => { act(() => root?.unmount()); root = undefined; host?.remove(); act(() => placements.takePlacements({})); });

function mount(slot: string, chatId?: string | null) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<PluginSlot slot={slot} height={120} chatId={chatId} />));
  return host;
}
const shown = (el: HTMLElement) => [...el.querySelectorAll('[data-plugin-surface]')].map((n) => n.getAttribute('data-plugin-surface'));

describe('PluginSlot', () => {
  it('gives the chat id to a chat.footer panel and to no other slot (#5069)', () => {
    const footerNotes: SurfaceEntry = { ...notes, slots: ['chat.footer'] };
    act(() => useStore.setState({ pluginSurfaces: [footerNotes, page], pluginGrants: { 'com.example.gpu': [] } }));
    const handshake = (el: HTMLElement) => {
      const frame = el.querySelector('iframe')!;
      const post = vi.fn();
      Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage: post } });
      act(() => { frame.dispatchEvent(new Event('load')); });
      return post.mock.calls[0][0] as Record<string, unknown>;
    };
    expect(handshake(mount('chat.footer', 'chatA'))).toMatchObject({ type: 'nekko-bridge', version: 1, chatId: 'chatA' });
    act(() => root!.unmount());
    root = undefined;
    host.remove();
    expect(handshake(mount('main', 'chatA'))).not.toHaveProperty('chatId');
  });

  it('gives a chat.footer panel null when there is no chat to sit under', () => {
    const footerNotes: SurfaceEntry = { ...notes, slots: ['chat.footer'] };
    act(() => useStore.setState({ pluginSurfaces: [footerNotes], pluginGrants: { 'com.example.gpu': [] } }));
    const frame = mount('chat.footer', null).querySelector('iframe')!;
    const post = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage: post } });
    act(() => { frame.dispatchEvent(new Event('load')); });
    expect(post.mock.calls[0][0]).toMatchObject({ chatId: null });
  });

  it('draws each plugin surface in the first slot it declares, titled with its plugin, in a frame', () => {
    act(() => useStore.setState({ pluginSurfaces: [monitor, notes, page, wallOnly], pluginGrants: { 'com.example.gpu': [] } }));
    const dock = mount('dock.monitors');
    expect(shown(dock)).toEqual([monitor.id]);
    expect(dock.textContent).toContain('Temperatures');
    expect(dock.textContent).toContain('from GPU kit');
    expect(dock.querySelector('iframe')?.getAttribute('src')).toBe('nekko-mod://com.example.gpu/ui/temps.html');
  });

  it('draws nothing in a slot no surface sits in', () => {
    act(() => useStore.setState({ pluginSurfaces: [monitor, notes, page, wallOnly] }));
    expect(mount('chat.header').innerHTML).toBe('');
  });

  it('moves a surface where the person placed it, and saves that in the engine', async () => {
    act(() => useStore.setState({ pluginSurfaces: [monitor, notes, page, wallOnly] }));
    const footer = mount('chat.footer');
    expect(shown(footer)).toEqual([]);
    await act(async () => { await placements.setPlacement(notes.id, 'chat.footer'); });
    expect(shown(footer)).toEqual([notes.id]);
    expect(update).toHaveBeenLastCalledWith({ placements: { [notes.id]: 'chat.footer' } });
    expect(JSON.parse(window.localStorage.getItem('nekko.placements')!)).toEqual({ [notes.id]: 'chat.footer' });
    await act(async () => { await placements.setPlacement(notes.id, null); });
    expect(shown(footer)).toEqual([]);
  });

  it('follows placements that arrive from the engine, ignoring slots the surface does not declare', () => {
    act(() => useStore.setState({ pluginSurfaces: [monitor, notes, page, wallOnly] }));
    const footer = mount('chat.footer');
    act(() => placements.takePlacements({ [notes.id]: 'chat.footer' }));
    expect(shown(footer)).toEqual([notes.id]);
    act(() => placements.takePlacements({ [notes.id]: 'rail' }));
    expect(shown(footer)).toEqual([]);
  });

  it('offers a move from the panel header when it has another place, and not for a monitor', async () => {
    act(() => useStore.setState({ pluginSurfaces: [monitor, notes, page, wallOnly] }));
    const settings = mount('settings.section');
    const pick = settings.querySelector<HTMLSelectElement>(`[data-place-select="${notes.id}"]`)!;
    expect([...pick.options].map((o) => o.value)).toEqual(['settings.section', 'chat.footer']);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(pick, 'chat.footer');
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(update).toHaveBeenLastCalledWith({ placements: { [notes.id]: 'chat.footer' } });
    expect(shown(settings)).toEqual([]);
    act(() => root?.unmount()); host.remove();
    expect(mount('dock.monitors').querySelector('[data-place-select]')).toBeNull();
  });
});
