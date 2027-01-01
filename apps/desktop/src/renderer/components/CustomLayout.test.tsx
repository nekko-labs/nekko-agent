// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SurfaceEntry } from '@nekko-agent/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const grid: SurfaceEntry = {
  id: 'com.example.grid:main', kind: 'layout', label: 'Grid', slots: ['main'], platforms: ['desktop'], entry: 'layout/index.html',
  from: { plugin: 'com.example.grid', name: 'Grid kit', version: '1.0.0', level: 'mod', verified: false },
};

let AgentsPage: typeof import('./CustomLayout.js').AgentsPage;
let READY_MS: number;
let LayoutSection: typeof import('./LayoutSection.js').LayoutSection;
let LayoutGallery: typeof import('./LayoutGallery.js').LayoutGallery;
let ModFrame: typeof import('../mods/ModFrame.js').ModFrame;
let layouts: typeof import('../layouts.js');
let useStore: typeof import('../store.js').useStore;
let root: Root | undefined;
let host: HTMLDivElement;
const update = vi.fn(async (patch: { layout?: string | null }) => ({ layout: patch.layout ?? null }));

beforeAll(async () => {
  (window as unknown as { nekkoChrome: object }).nekkoChrome = { platform: 'darwin', titleBarHeight: 0 };
  (window as unknown as { nekko: object }).nekko = { updateCustomizations: update };
  ({ AgentsPage, READY_MS } = await import('./CustomLayout.js'));
  ({ LayoutSection } = await import('./LayoutSection.js'));
  ({ LayoutGallery } = await import('./LayoutGallery.js'));
  ({ ModFrame } = await import('../mods/ModFrame.js'));
  layouts = await import('../layouts.js');
  ({ useStore } = await import('../store.js'));
});
beforeEach(() => {
  update.mockClear();
  act(() => {
    layouts.takeLayout(null);
    layouts.retryLayout();
    useStore.setState({ pluginSurfaces: [grid], pluginGrants: { 'com.example.grid': ['chats:read'] }, toasts: [] });
  });
});
afterEach(() => { act(() => root?.unmount()); root = undefined; host?.remove(); vi.useRealTimers(); });

function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

const page = () => render(<AgentsPage nekko={<div data-nekko-agents />} />);

describe('the Agents page with a custom layout', () => {
  it("draws Nekko's page until a layout from a plugin that is on is chosen", () => {
    page();
    expect(host.querySelector('[data-nekko-agents]')).not.toBeNull();
    act(() => layouts.takeLayout('com.example.grid:main'));
    expect(host.querySelector('[data-nekko-agents]')).toBeNull();
    const frame = host.querySelector('[data-custom-layout="com.example.grid:main"] iframe')!;
    expect(frame.getAttribute('src')).toBe('nekko-mod://com.example.grid/layout/index.html');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(host.textContent).toContain('The Grid kit plugin draws everything inside this frame');
    // The plugin turned off: its layout goes with it.
    act(() => useStore.setState({ pluginSurfaces: [] }));
    expect(host.querySelector('[data-nekko-agents]')).not.toBeNull();
  });

  it("gives the page back to Nekko when the layout doesn't say it drew in time", () => {
    vi.useFakeTimers();
    act(() => layouts.takeLayout('com.example.grid:main'));
    page();
    expect(host.querySelector('[data-custom-layout]')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(READY_MS + 1); });
    expect(host.querySelector('[data-nekko-agents]')).not.toBeNull();
    expect(useStore.getState().toasts.at(-1)?.message).toContain("Grid didn’t draw, so the Agents page is Nekko's again");
    // Still chosen; trying again draws it.
    act(() => layouts.retryLayout());
    expect(host.querySelector('[data-custom-layout]')).not.toBeNull();
  });

  it('gives the page back to Nekko when the layout navigates away', () => {
    act(() => layouts.takeLayout('com.example.grid:main'));
    page();
    const frame = host.querySelector('iframe')!;
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage: vi.fn() } });
    act(() => { frame.dispatchEvent(new Event('load')); });
    act(() => { frame.dispatchEvent(new Event('load')); });
    expect(host.querySelector('[data-nekko-agents]')).not.toBeNull();
    expect(useStore.getState().toasts.at(-1)?.message).toContain('Grid left its page');
  });

  it("goes back to Nekko's layout from the strip above it", async () => {
    act(() => layouts.takeLayout('com.example.grid:main'));
    page();
    await act(async () => { (host.querySelector('[data-custom-layout-off]') as HTMLButtonElement).click(); });
    expect(update).toHaveBeenCalledWith({ layout: null });
    expect(host.querySelector('[data-nekko-agents]')).not.toBeNull();
  });
});

describe('layout.ready', () => {
  async function connect(onReady?: () => void) {
    render(<ModFrame surface={grid} onReady={onReady} />);
    const frame = host.querySelector('iframe')!;
    const post = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: { postMessage: post } });
    act(() => { frame.dispatchEvent(new Event('load')); });
    const port = post.mock.calls[0][2][0] as MessagePort;
    const reply = new Promise<unknown>((resolve) => { port.onmessage = (e) => resolve(e.data); });
    port.postMessage({ id: 1, method: 'layout.ready' });
    return reply;
  }

  it("is answered for a layout's frame, needing no permission", async () => {
    const ready = vi.fn();
    expect(await connect(ready)).toEqual({ id: 1, result: null });
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it("is unknown to a panel's frame", async () => {
    expect(await connect()).toMatchObject({ id: 1, error: { code: 'unknown' } });
  });
});

describe('Plugins › Layouts (#5785)', () => {
  it("offers Nekko's layout and each plugin layout, and saves the choice", async () => {
    render(<LayoutGallery catalog={[]} more={() => null} />);
    const options = [...host.querySelectorAll('[data-layout-option]')].map((o) => o.getAttribute('data-layout-option'));
    expect(options).toEqual(['nekko', 'com.example.grid:main']);
    expect((host.querySelector('#layout-nekko') as HTMLInputElement).checked).toBe(true);
    await act(async () => { (host.querySelector('#layout-com\\.example\\.grid\\:main') as HTMLInputElement).click(); });
    expect(update).toHaveBeenCalledWith({ layout: 'com.example.grid:main' });
    expect((host.querySelector('#layout-com\\.example\\.grid\\:main') as HTMLInputElement).checked).toBe(true);
  });

  it('says when the chosen layout is off with its plugin, or failed to draw', () => {
    act(() => layouts.takeLayout('com.example.gone:main'));
    render(<LayoutGallery catalog={[]} more={() => null} />);
    expect(host.querySelector('[data-layout-missing]')).not.toBeNull();
    expect((host.querySelector('#layout-nekko') as HTMLInputElement).checked).toBe(true);
    act(() => { layouts.takeLayout('com.example.grid:main'); layouts.layoutFailed('com.example.grid:main'); });
    expect(host.textContent).toContain('It didn’t draw');
    act(() => (host.querySelector('[data-layout-retry]') as HTMLButtonElement).click());
    expect(host.textContent).not.toContain('It didn’t draw');
  });

  it('shows the catalog’s layouts that are not here yet', () => {
    render(<LayoutGallery catalog={[{ id: 'nekko.ide' } as never]} more={(c) => <span key={c.id} data-more={c.id} />} />);
    expect(host.querySelector('[data-layout-more] [data-more="nekko.ide"]')).not.toBeNull();
    render(<LayoutGallery catalog={[]} more={() => null} />);
    expect(host.querySelector('[data-layout-more]')).toBeNull();
  });
});

describe('Settings › Look and layout › Layout', () => {
  it('names the layout in use and leads to Plugins › Layouts', () => {
    render(<LayoutSection />);
    const line = () => host.querySelector('[data-layout-line]')!.textContent;
    expect(host.querySelector('[data-layout-option]')).toBeNull();
    expect(line()).toContain('Nekko’s layout');
    act(() => layouts.takeLayout('com.example.gone:main'));
    expect(line()).toContain('off or removed with its plugin');
    act(() => { layouts.takeLayout('com.example.grid:main'); layouts.layoutFailed('com.example.grid:main'); });
    expect(line()).toContain('It didn’t draw');
    act(() => (host.querySelector('[data-layout-change]') as HTMLButtonElement).click());
    expect(useStore.getState()).toMatchObject({ view: 'plugins', pluginSection: 'layouts' });
  });
});
