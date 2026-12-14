// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary } from '@nekko-agent/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../useGitStatus.js', () => ({ useGitStatus: () => ({ repo: true, branch: 'main', dirtyCount: 0, ahead: 0, behind: 0, workspaceId: 'w1' }) }));
vi.mock('./ResourceMonitor.js', () => ({ useCpuPct: () => 23, MonitorsPanel: () => <div data-fake-monitors>Hardware</div> }));

let StatusBar: typeof import('./StatusBar.js').StatusBar;
let useStore: typeof import('../store.js').useStore;
let simple: typeof import('../simpleMode.js');
let placements: typeof import('../placements.js');
let openers: typeof import('../chatOpeners.js');
let root: Root | undefined;
let host: HTMLDivElement;

const session = { id: 's1', title: 'Chat', workspaceId: 'w1', modelId: 'claude-opus-5-5', transcriptTokens: 276 * 1024 } as unknown as SessionSummary;

beforeAll(async () => {
  // jsdom has no SMIL: the Gentleface folder icon pauses its animation on mount.
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  (window as unknown as { nekko: object }).nekko = { updateCustomizations: vi.fn(async () => ({})) };
  ({ StatusBar } = await import('./StatusBar.js'));
  ({ useStore } = await import('../store.js'));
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
