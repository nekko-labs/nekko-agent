// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary, SurfaceEntry } from '@nekko-agent/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../useGitStatus.js', () => ({ useGitStatus: () => ({ repo: true, branch: 'main', dirtyCount: 0, ahead: 0, behind: 0, workspaceId: 'w1' }) }));
vi.mock('./ResourceMonitor.js', () => ({ useCpuPct: () => 23, MonitorsPanel: () => <div data-fake-monitors>Hardware</div> }));

let StatusBar: typeof import('./StatusBar.js').StatusBar;
let useStore: typeof import('../store.js').useStore;
let simple: typeof import('../simpleMode.js');
let placements: typeof import('../placements.js');
let openers: typeof import('../chatOpeners.js');
let resetStoppedItems: typeof import('../mods/PluginStatusItem.js').resetStoppedItems;
let resetPluginLimits: typeof import('../mods/handlers.js').resetPluginLimits;
let root: Root | undefined;
let host: HTMLDivElement;

const session = { id: 's1', title: 'Chat', workspaceId: 'w1', modelId: 'claude-opus-5-5', transcriptTokens: 276 * 1024 } as unknown as SessionSummary;

beforeAll(async () => {
  // jsdom has no SMIL: the Gentleface folder icon pauses its animation on mount.
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  (window as unknown as { nekko: object }).nekko = { updateCustomizations: vi.fn(async () => ({})) };
  // The desktop shell's bridge: plugin frames only load there.
  (window as unknown as { nekkoChrome: object }).nekkoChrome = { platform: 'darwin', titleBarHeight: 0 };
  ({ StatusBar } = await import('./StatusBar.js'));
  ({ useStore } = await import('../store.js'));
  ({ resetStoppedItems } = await import('../mods/PluginStatusItem.js'));
  ({ resetPluginLimits } = await import('../mods/handlers.js'));
  simple = await import('../simpleMode.js');
  placements = await import('../placements.js');
  openers = await import('../chatOpeners.js');
});

beforeEach(() => {
  act(() => useStore.setState({
    view: 'command',
    activeSessionId: 's1',
    sessions: [session],
    models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', contextLength: 1024 * 1024 }] as never,
    settings: { workspaces: [{ id: 'w1', name: 'sync-client', path: '/code/sync-client', addedAt: 0 }] } as never,
    sessionCtxEstimate: {},
  }));
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  act(() => { simple.setChoice('statusbar', null); placements.takePlacements({}); });
});

function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<StatusBar />));
  return host;
}
const item = (id: string) => host.querySelector<HTMLButtonElement>(`[data-statusbar-item="${id}"]`);
const slot = (id: string) => [...host.querySelectorAll(`[data-statusbar-slot="${id}"] [data-statusbar-item]`)].map((n) => n.getAttribute('data-statusbar-item'));

describe('Status bar', () => {
  it('is off by default and draws nothing', () => {
    mount();
    expect(host.querySelector('[data-status-bar]')).toBeNull();
    expect(host.innerHTML).toBe('');
  });

  it('comes on with the Status bar switch and goes again when it is off', () => {
    mount();
    act(() => simple.setChoice('statusbar', 'show'));
    expect(host.querySelector('[data-status-bar]')).not.toBeNull();
    act(() => simple.setChoice('statusbar', 'hide'));
    expect(host.querySelector('[data-status-bar]')).toBeNull();
  });

  it('says the branch, folder, model, context used and CPU of the current chat, in the registry slots', () => {
    act(() => simple.setChoice('statusbar', 'show'));
    mount();
    expect(slot('statusbar.start')).toEqual(['branch', 'folder']);
    expect(slot('statusbar.end')).toEqual(['model', 'context', 'cpu']);
    expect(item('branch')!.textContent).toBe('main');
    expect(item('folder')!.textContent?.trim()).toBe('sync-client');
    expect(item('model')!.textContent).toBe('Opus 5.5');
    expect(item('context')!.textContent).toBe('276k / 1.0M');
    expect(item('cpu')!.textContent).toBe('cpu 23%');
  });

  it('keeps only the CPU when no chat is on screen', () => {
    act(() => simple.setChoice('statusbar', 'show'));
    act(() => useStore.setState({ view: 'settings' }));
    mount();
    expect([...host.querySelectorAll('[data-statusbar-item]')].map((n) => n.getAttribute('data-statusbar-item'))).toEqual(['cpu']);
  });

  it('follows a placement into the other slot', () => {
    act(() => simple.setChoice('statusbar', 'show'));
    act(() => placements.takePlacements({ 'statusitem.cpu': 'statusbar.start' }));
    mount();
    expect(slot('statusbar.start')).toEqual(['branch', 'folder', 'cpu']);
    expect(slot('statusbar.end')).toEqual(['model', 'context']);
  });

  it('opens the model picker and the folder list of this chat', () => {
    act(() => simple.setChoice('statusbar', 'show'));
    const seen: string[] = [];
    const on = (e: Event) => seen.push(`${e.type}:${(e as CustomEvent<{ sessionId: string }>).detail.sessionId}`);
    window.addEventListener(openers.OPEN_MODEL_EVENT, on);
    window.addEventListener(openers.OPEN_FOLDER_EVENT, on);
    mount();
    act(() => item('model')!.click());
    act(() => item('folder')!.click());
    window.removeEventListener(openers.OPEN_MODEL_EVENT, on);
    window.removeEventListener(openers.OPEN_FOLDER_EVENT, on);
    expect(seen).toEqual([`${openers.OPEN_MODEL_EVENT}:s1`, `${openers.OPEN_FOLDER_EVENT}:s1`]);
  });

  it('opens Git from the branch, the context panel from the context, and the Hardware monitor from the CPU', () => {
    act(() => simple.setChoice('statusbar', 'show'));
    act(() => useStore.setState({ contextPanelOpen: false }));
    mount();
    act(() => item('branch')!.click());
    expect(useStore.getState().view).toBe('git');
    act(() => useStore.setState({ view: 'command' }));
    act(() => item('context')!.click());
    expect(useStore.getState().contextPanelOpen).toBe(true);
    expect(document.querySelector('[data-statusbar-panel]')).toBeNull();
    act(() => item('cpu')!.click());
    expect(document.querySelector('[data-statusbar-panel] [data-fake-monitors]')).not.toBeNull();
    expect(item('cpu')!.getAttribute('aria-expanded')).toBe('true');
  });
});

describe("Plugins' status bar items (#4976)", () => {
  const builds: SurfaceEntry = {
    id: 'com.example.ci:builds', kind: 'statusitem', label: 'Builds', slots: ['statusbar.start', 'statusbar.end'], platforms: ['desktop'], entry: 'status.html',
    from: { plugin: 'com.example.ci', name: 'CI kit', version: '1.0.0', level: 'mod', verified: false },
  };
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const frame = () => host.querySelector('iframe');

  /** Loads the item's page, and returns the page's end of the bridge with what it was sent. */
  function connect() {
    const post = vi.fn();
    Object.defineProperty(frame()!, 'contentWindow', { configurable: true, value: { postMessage: post } });
    act(() => { frame()!.dispatchEvent(new Event('load')); });
    const page = post.mock.calls[0][2][0] as MessagePort;
    const got: { type?: string; id?: number; error?: { code: string } }[] = [];
    page.onmessage = (e) => got.push(e.data);
    let id = 0;
    return { got, say: async (text: unknown) => { page.postMessage({ id: ++id, method: 'status.set', params: { text } }); await settle(); } };
  }

  beforeEach(() => {
    resetPluginLimits();
    resetStoppedItems();
    act(() => {
      simple.setChoice('statusbar', 'show');
      useStore.setState({ pluginSurfaces: [builds], pluginGrants: { 'com.example.ci': [] } });
    });
  });
  afterEach(() => act(() => useStore.setState({ pluginSurfaces: [], pluginGrants: {}, pluginContent: {} })));

  it('draws the text the page gives, after the official items, and names the plugin', async () => {
    mount();
    // The page's frame is there but never shown, and the bar has no button for it until it says something.
    expect(frame()!.closest('[hidden]')).not.toBeNull();
    expect(slot('statusbar.start')).toEqual(['branch', 'folder']);
    const page = connect();
    await page.say('3 running');
    expect(slot('statusbar.start')).toEqual(['branch', 'folder', builds.id]);
    expect(item(builds.id)!.textContent).toBe('3 running');
    expect(item(builds.id)!.getAttribute('aria-label')).toBe('Builds: 3 running. From the CI kit plugin');
    await page.say('');
    expect(item(builds.id)).toBeNull();
  });

  it('draws plain text only: markup stays text, hidden characters go, a long line is cut', async () => {
    mount();
    const page = connect();
    await page.say('<b>a</b>\u202E\u200B\n b');
    expect(item(builds.id)!.textContent).toBe('<b>a</b> b');
    expect(item(builds.id)!.querySelector('b')).toBeNull();
    await page.say('x'.repeat(200));
    expect(item(builds.id)!.textContent).toBe(`${'x'.repeat(39)}…`);
    await page.say({ html: 'no' });
    expect(page.got.at(-1)!.error!.code).toBe('failed');
  });

  it('tells the page about a click, and only that', async () => {
    mount();
    const page = connect();
    await page.say('3 running');
    act(() => item(builds.id)!.click());
    await settle();
    expect(page.got.filter((m) => m.type)).toEqual([{ type: 'click' }]);
  });

  it('refuses a flood of changes', async () => {
    mount();
    const page = connect();
    for (let i = 0; i < 31; i++) await page.say(`n ${i}`);
    expect(page.got.at(-1)!.error!.code).toBe('failed');
    expect(item(builds.id)!.textContent).toBe('n 29');
  });

  it('is stopped for good when its page takes the focus, and the focus goes back', async () => {
    const pushToast = vi.fn();
    act(() => useStore.setState({ pushToast } as never));
    mount();
    const typing = document.body.appendChild(document.createElement('input'));
    const page = connect();
    await page.say('3 running');
    act(() => typing.focus());
    act(() => { frame()!.focus(); window.dispatchEvent(new Event('blur')); });
    await settle();
    expect(frame()).toBeNull();
    expect(item(builds.id)).toBeNull();
    expect(document.activeElement).toBe(typing);
    expect(pushToast).toHaveBeenCalledTimes(1);
    expect(pushToast.mock.calls[0][1]).toContain('CI kit');
    // Hiding and showing the bar doesn't bring it back; a new version of the plugin does.
    act(() => simple.setChoice('statusbar', 'hide'));
    act(() => simple.setChoice('statusbar', 'show'));
    expect(frame()).toBeNull();
    act(() => useStore.setState({ pluginContent: { 'com.example.ci': 'v2' } }));
    expect(frame()).not.toBeNull();
    typing.remove();
  });

  it('goes when its page opens something else', async () => {
    mount();
    const page = connect();
    await page.say('3 running');
    act(() => { frame()!.dispatchEvent(new Event('load')); });
    expect(item(builds.id)).toBeNull();
  });

  it('sits where the person moved it, and its page stops with the bar', () => {
    mount();
    act(() => placements.takePlacements({ [builds.id]: 'statusbar.end' }));
    expect(host.querySelector('[data-statusbar-slot="statusbar.end"] iframe')).not.toBeNull();
    expect(placements.movables([builds], {})[0].places).toEqual(['statusbar.start', 'statusbar.end']);
    act(() => simple.setChoice('statusbar', 'hide'));
    expect(frame()).toBeNull();
  });
});
