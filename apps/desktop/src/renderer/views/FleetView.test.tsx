// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
HTMLCanvasElement.prototype.getContext = (() => null) as never;
const free = { chatActive: false, userActive: false, strain: [] };
const soon = Date.now() + 3600e3;
Object.assign(window, { nekko: {
  cloudStatus: async () => ({ signedIn: false, account: null }),
  fleetActivity: async () => ({ ...free, form: 'laptop' }),
  engineStatus: async () => ({ running: true, resident: [{ id: 'small-3b' }] }),
  computerEngineStatus: async () => ({ running: true, resident: [{ id: 'big-32b' }] }),
  listTasks: async () => [{ id: 't1', title: 'Weekly notes', status: 'active', nextRunAt: soon }, { id: 't2', title: 'Old one', status: 'paused', nextRunAt: soon }],
  computerRead: async (id: string, what: string) => what === 'tasks:list'
    ? [{ id: 't3', title: 'Nightly tests', status: 'active', nextRunAt: soon, waitingSince: Date.now() - 60e3 }]
    : { ...free, form: 'vm', chatActive: id === 'busy' },
} });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { FleetView } = await import('./FleetView.js');
const { useStore } = await import('../store.js');
const { useFleet, readSaved } = await import('../fleet.js');
const { liveOf } = await import('../components/fleet/fleetRows.js');
const { couldTake } = await import('../components/fleet/FleetPanel.js');

const computer = (id: string, name: string, state = 'online') => ({ id, name, state, read: true, change: true, relayUrl: 'wss://relay.example.com' });
const big = { model: 'big-32b', tier: 'Heavy' as const, dedicated: true };
let root: Root;
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const press = (key: string) => act(async () => { $('canvas').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
const click = (e: Element | undefined | null) => act(async () => { (e as HTMLElement).click(); });
const radio = (word: string) => [...document.querySelectorAll('[role=radio]')].find((b) => b.textContent === word);
const total = (t: string) => $(`[data-fleet-total=${t}] b`).textContent;

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('fleet:default', JSON.stringify({ setupSeen: true, hosts: { busy: big, vm: big, gone: big }, queue: [{ id: 'q1', sessionId: 's', text: 'Move the tables', effort: 'Heavy', at: 1 }] }));
  useFleet.setState({ profile: null });
  useStore.setState({ computers: [computer('busy', 'Studio'), computer('vm', 'Build box'), computer('gone', 'Closet', 'offline')], sessions: [] } as never);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<FleetView />));
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); });

it('opens on the map, with every computer in one total', () => {
  expect($('[data-fleet-map] canvas').getAttribute('aria-label')).toContain('Map of your computers');
  expect([total('working'), total('free'), total('person'), total('away')]).toEqual(['1', '1', '0', '2']);
  const panel = $('[data-fleet-panel=all]').textContent!;
  expect(panel).toContain('4 computers');
  expect(panel).toContain('Move the tables');
  expect(panel).toContain('Nightly tests');
  expect(panel).toContain('Weekly notes');
  expect(panel).not.toContain('Old one');
});

it('moves between computers with the keyboard and shows each one beside the map', async () => {
  await press('ArrowRight');
  expect($('[data-fleet-panel]').dataset.fleetPanel).toBe('here');
  expect($('.fleet-map [role=status]').textContent).toContain('This computer');
  await press('Escape');
  expect($('[data-fleet-panel]').dataset.fleetPanel).toBe('all');
});

it('sets when a computer works from its panel, and keeps its hours while it is off', async () => {
  await click([...document.querySelectorAll('[data-fleet-panel] button')].find((b) => b.textContent === 'Build box' ));
  expect($('[data-fleet-panel]').dataset.fleetPanel).toBe('vm');
  expect($('[data-computer-art]').getAttribute('data-computer-art')).toBe('vm');
  await click(radio('Set hours'));
  expect(useFleet.getState().hosts.vm).toMatchObject({ dedicated: true, paused: false, hours: { from: '18:00', to: '08:00' } });
  await click($('[data-fleet-hours] button'));
  expect(useFleet.getState().hosts.vm.hours!.days).toEqual([0, 2, 3, 4, 5, 6]);
  await click(radio('Never'));
  expect(useFleet.getState().hosts.vm.paused).toBe(true);
  await click(radio('Set hours'));
  expect(useFleet.getState().hosts.vm.hours!.days).toEqual([0, 2, 3, 4, 5, 6]);
  expect(readSaved('default').hosts.vm.hours!.days).toEqual([0, 2, 3, 4, 5, 6]);
  await click(radio('Always on'));
  expect(useFleet.getState().hosts.vm.hours).toBeUndefined();
});

it('remembers what each computer said it is', () => {
  expect(readSaved('default').forms).toEqual({ here: 'laptop', busy: 'vm', vm: 'vm' });
});

it('says what a computer is doing, work first', () => {
  const night = { ...big, hours: { days: [0, 1, 2, 3, 4, 5, 6], from: '18:00', to: '08:00' } }, noon = new Date(2026, 0, 5, 12);
  expect(liveOf(false, big, 'free')).toBe('offline');
  expect(liveOf(true, undefined, 'free')).toBe('unset');
  expect(liveOf(true, night, 'free', noon)).toBe('hours');
  expect(liveOf(true, night, 'working', noon)).toBe('working');
  expect(liveOf(true, { ...big, paused: true }, 'free')).toBe('paused');
  expect(liveOf(true, big, null)).toBe('unknown');
});

it('offers a waiting prompt only to a computer large enough for it', () => {
  const q = [{ id: 'q', sessionId: 's', text: 'x', effort: 'Heavy' as const, at: 1 }];
  expect(couldTake(big, q)).toHaveLength(1);
  expect(couldTake({ ...big, tier: 'Quick' }, q)).toHaveLength(0);
  expect(couldTake({ ...big, paused: true }, q)).toHaveLength(0);
});
