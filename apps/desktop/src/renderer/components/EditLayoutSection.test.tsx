// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SurfaceEntry } from '@nekko-agent/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const from = { plugin: 'com.example.gpu', name: 'GPU kit', version: '1.0.0', level: 'mod' as const, verified: false };
const notes: SurfaceEntry = { id: 'com.example.gpu:notes', kind: 'panel', label: 'Notes', slots: ['board.pane', 'chat.footer', 'settings.section', 'main'], platforms: ['desktop'], entry: 'ui/notes.html', from };
const wallOnly: SurfaceEntry = { id: 'com.example.gpu:wall', kind: 'panel', label: 'Wall', slots: ['board.pane'], platforms: ['desktop'], entry: 'ui/wall.html', from };
const monitor: SurfaceEntry = { id: 'com.example.gpu:temps', kind: 'monitor', label: 'Temperatures', slots: ['dock.monitors'], platforms: ['desktop'], entry: 'ui/temps.html', from };

let EditLayoutSection: typeof import('./EditLayoutSection.js').EditLayoutSection;
let useStore: typeof import('../store.js').useStore;
let placements: typeof import('../placements.js');
let simple: typeof import('../simpleMode.js');
let root: Root | undefined;
let host: HTMLDivElement;
const update = vi.fn(async (patch: { placements?: object; pieces?: object }) => ({ placements: patch.placements }));

beforeAll(async () => {
  (window as unknown as { nekko: object }).nekko = { updateCustomizations: update };
  ({ EditLayoutSection } = await import('./EditLayoutSection.js'));
  ({ useStore } = await import('../store.js'));
  placements = await import('../placements.js');
  simple = await import('../simpleMode.js');
});
afterEach(() => { act(() => root?.unmount()); root = undefined; host?.remove(); act(() => placements.takePlacements({})); update.mockClear(); });

function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<EditLayoutSection />));
  return host;
}
const rows = () => [...host.querySelectorAll('[data-movable]')].map((n) => n.getAttribute('data-movable'));
const select = (id: string) => host.querySelector<HTMLSelectElement>(`[data-place-select="${id}"]`)!;
function choose(id: string, value: string) {
  const el = select(id);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('Edit layout', () => {
  it('lists Effort and each plugin panel that has more than one place, never the wall', () => {
    act(() => useStore.setState({ pluginSurfaces: [notes, wallOnly, monitor] }));
    mount();
    expect(rows()).toEqual(['control.effort', notes.id]);
    expect([...select(notes.id).options].map((o) => o.textContent)).toEqual(['Under the message box (where it starts)', 'Settings › Plugins', 'Its own page']);
    expect([...select('control.effort').options].map((o) => o.value)).toEqual(['chat.composer', 'titlebar.end']);
    expect(host.querySelector('[data-edit-layout-no-plugins]')).toBeNull();
  });

  it('moves a piece as a placement, and puts it back', async () => {
    act(() => useStore.setState({ pluginSurfaces: [notes] }));
    mount();
    expect(host.querySelector(`[data-place-reset="${notes.id}"]`)).toBeNull();
    choose(notes.id, 'main');
    await act(async () => {});
    expect(update).toHaveBeenLastCalledWith({ placements: { [notes.id]: 'main' } });
    expect(select(notes.id).value).toBe('main');
    act(() => host.querySelector<HTMLButtonElement>(`[data-place-reset="${notes.id}"]`)!.click());
    await act(async () => {});
    expect(update).toHaveBeenLastCalledWith({ placements: {} });
    expect(select(notes.id).value).toBe('chat.footer');
  });

  it('choosing where a piece starts removes the placement instead of saving it', async () => {
    act(() => { useStore.setState({ pluginSurfaces: [] }); placements.takePlacements({ 'control.effort': 'titlebar.end' }); });
    mount();
    expect(select('control.effort').value).toBe('titlebar.end');
    choose('control.effort', 'chat.composer');
    await act(async () => {});
    expect(update).toHaveBeenLastCalledWith({ placements: {} });
  });

  it('says when no plugin panel can move, and when Effort is hidden', () => {
    act(() => { useStore.setState({ pluginSurfaces: [wallOnly, monitor] }); simple.setChoice('effort', 'hide'); });
    mount();
    expect(rows()).toEqual(['control.effort']);
    expect(host.querySelector('[data-edit-layout-no-plugins]')).not.toBeNull();
    expect(host.textContent).toContain('Hidden in What shows');
    act(() => simple.setChoice('effort', null));
  });
});
