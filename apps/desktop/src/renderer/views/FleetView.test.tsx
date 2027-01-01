// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
HTMLCanvasElement.prototype.getContext = (() => null) as never;
Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
const free = { chatActive: false, userActive: false, strain: [] };
const soon = Date.now() + 3600e3;
Object.assign(window, { nekko: {
  cloudStatus: async () => ({ signedIn: false, account: null }),
  fleetActivity: async () => ({ ...free, form: 'laptop' }),
  engineStatus: async () => ({ running: true, resident: [{ id: 'small-3b' }] }),
  computerEngineStatus: async () => ({ running: true, resident: [{ id: 'big-32b' }] }),
  listTasks: async () => [{ id: 't1', title: 'Weekly notes', status: 'active', nextRunAt: soon }, { id: 't2', title: 'Old one', status: 'paused', nextRunAt: soon }],
  listWorkflows: async () => ({ workflows: [{ id: 'w1', name: 'Release notes', enabled: true, nextRunAt: soon }], runs: [] }),
  onTasksUpdated: () => () => {}, onWorkflowsUpdated: () => () => {}, onRunnersChanged: () => () => {},
  listRunners: async () => [{ config: { id: 'r1', scope: { kind: 'org', org: 'acme' }, label: 'mac' }, repos: ['acme/app'], slots: [{ state: 'running', vm: 'v1', job: { job: 'desktop tests', repo: 'acme/app' } }, { state: 'ready', job: null }] }],
  fleetRunners: async () => ({ orgs: [{ orgName: 'Acme', computers: [{ deviceId: 'bbbbbbbb-bbb0-4000-8000-000000000000', you: false, online: true, runners: [{ label: 'mac', state: 'running', busy: 2, slots: 2 }] }] }] }),
  computerRead: async (id: string, what: string) => what === 'workflows:list' ? id === 'busy' ? [{ id: 'w2', name: 'Review pull requests', enabled: true, lastStatus: 'running' }] : [] : what === 'tasks:list'
    ? [{ id: 't3', title: 'Nightly tests', status: 'active', nextRunAt: soon, waitingSince: Date.now() - 60e3 }]
    : { ...free, form: 'vm', chatActive: id === 'busy' },
} });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { FleetView } = await import('./FleetView.js');
const { useStore } = await import('../store.js');
const { useFleet, readSaved } = await import('../fleet.js');
const { liveOf, ciElsewhere, runsTask } = await import('../components/fleet/fleetRows.js');

const computer = (id: string, name: string, state = 'online') => ({ id, name, state, read: true, change: true, relayUrl: 'wss://relay.example.com' });
const big = { model: 'big-32b', tier: 'Heavy' as const, dedicated: true };
let root: Root;
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const click = (e: Element | undefined | null) => act(async () => { (e as HTMLElement).click(); });
const radio = (word: string) => [...document.querySelectorAll('[role=radio]')].find((b) => b.textContent === word);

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

it('opens on the flow map, with every computer on it', () => {
  expect($('[data-fleet-page]').textContent).toContain('Studio');
  expect($('[data-fleet-page]').textContent).toContain('Build box');
});

it('counts a computer as working for a scheduled task or a CI job, each organization’s list read once', async () => {
  await click([...document.querySelectorAll('[role=tab]')].find((b) => b.textContent === 'Computers'));
  // This computer runs a CI job, Studio a scheduled task.
  expect([...document.querySelectorAll('[data-fleet-live]')].map((e) => e.getAttribute('data-fleet-live'))).toEqual(['working', 'working', 'free', 'offline']);
  expect(runsTask({ workflows: [{ lastStatus: 'running' }], runs: [] })).toBe(true);
  expect(runsTask([{ lastStatus: 'success' }, null])).toBe(false);
  const c = { deviceId: '8ac1b572-a17f-4000-8000-000000000000', name: 'Studio', os: 'macos', online: true, seenAt: 1, you: false, runners: [{ label: 'mac', state: 'running' as const, busy: 2, slots: 2 }] };
  expect(ciElsewhere({ orgs: [{ orgName: 'A', computers: [c] }, { orgName: 'B', computers: [{ ...c, deviceId: 'ffffffff-ffff-4000-8000-000000000000', online: false }] }] })).toEqual(['f8ac1b572a17']);
});

it('sets when a computer works, and keeps its hours while it is off', async () => {
  await click([...document.querySelectorAll('[role=tab]')].find((b) => b.textContent === 'Allocation'));
  await click($('[data-flow-computer=vm]'));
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

it('draws Allocation as a map, and changes a computer from it', async () => {
  await click([...document.querySelectorAll('[role=tab]')].find((b) => b.textContent === 'Allocation'));
  const map = $('[data-fleet-allocation]');
  expect(map.textContent).toContain('Heavy tasks');
  expect(map.textContent).toContain('big-32b');
  await click([...map.querySelectorAll('[role=radio], input[type=radio], button')].find((e) => (e.closest('label') ?? e).textContent?.startsWith('Favor dedicated')));
  expect(readSaved('default').preference).toBe('Dedicated');
  await click(map.querySelector('[data-flow-computer=vm]'));
  expect($('[data-fleet-allocation] select').getAttribute('aria-label')).toBe('Build box model');
  await click(radio('Quick'));
  expect(readSaved('default').hosts.vm.tier).toBe('Quick');
});
