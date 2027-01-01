// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudStatus } from '@nekko-agent/shared';
import { CLOUD_RELAY_URL } from '@nekko-agent/shared';
import { useStore } from './store.js';
import { allocationDisconnected, allocationMissed, allocationReady, fleetGate, fleetHosts, readSaved, useFleet } from './fleet.js';

const cloud = (plan: string, staff = false) => ({ signedIn: true, account: { email: 'a@b.c', plan, canSync: true, staff } }) as unknown as CloudStatus;
const store = (entries: Record<string, string>) => ({ getItem: (k: string) => entries[k] ?? null });

it('unlocks Fleet with Pro, Team, staff or a server of your own', () => {
  expect(fleetGate(null, [])).toBe('locked');
  expect(fleetGate(cloud('free'), [])).toBe('locked');
  expect(fleetGate(cloud('pro'), [])).toBe('ready');
  expect(fleetGate(cloud('team'), [])).toBe('ready');
  expect(fleetGate(cloud('free', true), [])).toBe('ready');
  expect(fleetGate(cloud('free'), [{ relayUrl: CLOUD_RELAY_URL }])).toBe('locked');
  expect(fleetGate(cloud('free'), [{ relayUrl: 'wss://relay.example.com' }])).toBe('ready');
  // Organization and account computers ride Nekko Cloud, not a server you run.
  expect(fleetGate(null, [{ relayUrl: 'wss://relay.example.com', fleet: 'org' }, { relayUrl: 'wss://relay.example.com', account: true }])).toBe('locked');
});

it('reads saved state, keeping the first page\'s preference', () => {
  expect(readSaved('p', store({}))).toEqual({ preference: 'Balanced', hosts: {}, placements: [], queue: [], forms: {}, setupSeen: false });
  expect(readSaved('p', store({ 'fleet-routing:p': 'Personal' })).preference).toBe('Personal');
  expect(readSaved('p', store({ 'fleet:p': '{"preference":"Dedicated","hosts":{"x":{"model":"m","tier":"Quick","dedicated":false}}}' })).hosts.x.model).toBe('m');
  expect(readSaved('p', store({ 'fleet:p': 'not json' })).preference).toBe('Balanced');
});

it('uses only computers with a model chosen', () => {
  const saved = { a: { model: 'm', tier: 'Quick' as const, dedicated: false }, b: { model: '', tier: 'Heavy' as const, dedicated: true } };
  expect(fleetHosts(saved, [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }])).toEqual([{ id: 'a', name: 'A', model: 'm', tier: 'Quick', dedicated: false }]);
});

beforeEach(() => { localStorage.clear(); useFleet.setState({ profile: null }); });
it('remembers choices per chat and placements per profile', () => {
  const f = useFleet.getState();
  f.load('p');
  f.choose('s1', true);
  f.refuse('s1', 'busy');
  expect(useFleet.getState().refused.s1).toBe('busy');
  f.choose('s1', true);
  expect(useFleet.getState().chosen.s1).toBe(true);
  expect(useFleet.getState().refused.s1).toBeUndefined();
  f.setHost('x', { model: 'm' });
  f.placed({ sessionId: 'n', hostId: 'x', hostName: 'X', effort: 'Quick', reason: 'r', title: 't', at: 1 });
  expect(readSaved('p').placements).toHaveLength(1);
  expect(readSaved('p').hosts.x).toEqual({ model: 'm', tier: 'Standard', dedicated: false });
});

it('keeps a queue first in, first out, one prompt per chat, across restarts', () => {
  const f = useFleet.getState();
  f.load('p');
  const a = f.enqueue({ sessionId: 's1', text: 'one', effort: 'Heavy' });
  f.enqueue({ sessionId: 's2', text: 'two', effort: 'Quick' });
  f.enqueue({ sessionId: 's1', text: 'one again', effort: 'Heavy' });
  expect(useFleet.getState().queue.map((q) => q.text)).toEqual(['two', 'one again']);
  expect(readSaved('p').queue.map((q) => q.text)).toEqual(['two', 'one again']);
  expect(f.dequeue(a.id)).toBeNull();
  expect(f.dequeue(useFleet.getState().queue[0].id)?.text).toBe('two');
  expect(readSaved('p', store({ 'fleet:p': '{"queue":[{"id":"x"},{"id":"q","sessionId":"s","text":"t","effort":"Quick","at":1}]}' })).queue).toHaveLength(1);
});

describe('the setting every window and phone shares (#6197)', () => {
  const sent: unknown[] = [];
  let refuse = false;
  beforeEach(() => {
    sent.length = 0; refuse = false;
    vi.stubGlobal('nekko', { fleetSetAllocation: (c: unknown) => { sent.push(JSON.parse(JSON.stringify(c))); return refuse ? Promise.reject(new Error('no')) : Promise.resolve({}); } });
    useFleet.getState().load('p');
  });
  afterEach(async () => { await allocationReady(); vi.unstubAllGlobals(); useStore.setState({ settings: null }); });

  it('sends only what changed, and says when hours are taken away', async () => {
    useStore.setState({ settings: { fleetAllocation: { preference: 'Balanced', hosts: {} } } as never });
    useFleet.getState().setHost('x', { tier: 'Heavy' });
    useFleet.getState().setHost('x', { dedicated: false, hours: undefined });
    useFleet.getState().setPreference('Dedicated');
    await allocationReady();
    expect(sent).toEqual([{ profile: 'p', hosts: { x: { tier: 'Heavy' } } }, { profile: 'p', hosts: { x: { dedicated: false, hours: null } } }, { profile: 'p', preference: 'Dedicated' }]);
  });
  it('names the profile it was made in, also in a window from before any was saved', () => {
    useStore.setState({ settings: { fleetAllocation: { preference: 'Balanced', hosts: {} } } as never });
    useFleet.getState().load('default');
    useFleet.getState().setPreference('Dedicated');
    expect(sent).toEqual([{ profile: 'p_personal', preference: 'Dedicated' }]);
  });
  it('gives the engine what was kept here once, and follows it from then on', () => {
    useFleet.getState().follow(undefined);
    expect(sent).toEqual([]);
    useFleet.setState({ hosts: { x: { model: 'm', tier: 'Quick', dedicated: true } } });
    useFleet.getState().follow(undefined);
    expect(sent).toEqual([{ profile: 'p', start: { preference: 'Balanced', hosts: { x: { model: 'm', tier: 'Quick', dedicated: true } } } }]);
    useFleet.getState().follow({ preference: 'Personal', hosts: { x: { model: 'm', tier: 'Heavy', dedicated: true, paused: true } } });
    expect(useFleet.getState().hosts.x.paused).toBe(true);
    expect(readSaved('p').preference).toBe('Personal');
    expect(sent).toHaveLength(1);
  });
  it('gives the whole of it first, so no phone writes over what was not moved yet', () => {
    useStore.setState({ settings: {} as never });
    useFleet.setState({ hosts: { x: { model: 'm', tier: 'Quick', dedicated: true } } });
    useFleet.getState().setPreference('Dedicated');
    expect(sent).toEqual([{ profile: 'p', start: { preference: 'Dedicated', hosts: { x: { model: 'm', tier: 'Quick', dedicated: true } } }, preference: 'Dedicated' }]);
  });
  it('keeps edits ordered and waits for saved choices after an event gap', async () => {
    useStore.setState({ settings: { fleetAllocation: { preference: 'Balanced', hosts: {} } } as never });
    useFleet.getState().setPreference('Dedicated');
    useFleet.getState().setPreference('Personal');
    expect(sent).toHaveLength(1);
    await allocationReady();
    expect(sent[1]).toMatchObject({ preference: 'Personal' });
    window.nekko.getSettings = vi.fn().mockRejectedValue(new Error('offline'));
    allocationDisconnected();
    expect(await allocationReady()).toBe(false);
    expect(window.nekko.getSettings).not.toHaveBeenCalled();
    allocationMissed();
    expect(await allocationReady()).toBe(false);
    window.nekko.getSettings = vi.fn().mockResolvedValue({ activeProfileId: 'p', experimental: { fleet: true }, fleetAllocation: { preference: 'Balanced', hosts: {} } });
    expect(await allocationReady()).toBe(true);
    expect(useFleet.getState().preference).toBe('Balanced');
  });
  it('rejects a new profile while the cache is still on the previous one', async () => {
    const next = { activeProfileId: 'q', experimental: { fleet: true }, fleetAllocation: { preference: 'Balanced', hosts: {} } };
    useStore.setState({ settings: next as never });
    window.nekko.getSettings = vi.fn().mockResolvedValue(next);
    expect(await allocationReady(true)).toBe(false);
    expect(useFleet.getState().profile).toBe('p');
  });
  it('retries only the seed and follows the authoritative read', async () => {
    const current = { activeProfileId: 'p', experimental: { fleet: true }, profiles: [{ id: 'p', name: 'Work' }] };
    useStore.setState({ settings: current as never });
    window.nekko.fleetAllocationSupported = vi.fn().mockResolvedValue(true);
    window.nekko.getSettings = vi.fn().mockResolvedValueOnce(current).mockResolvedValue({ ...current, fleetAllocation: { preference: 'Balanced', hosts: {} } });
    expect(await allocationReady(true)).toBe(true);
    expect(Object.keys(sent.at(-1) as object).sort()).toEqual(['profile', 'start']);
    expect(window.nekko.getSettings).toHaveBeenCalledTimes(2);
  });
  it('uses local choices only on a confirmed older daemon', async () => {
    useStore.setState({ settings: {} as never });
    window.nekko.getSettings = vi.fn().mockResolvedValue({ activeProfileId: 'p', experimental: { fleet: true } });
    window.nekko.fleetAllocationSupported = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(false);
    expect(await allocationReady(true)).toBe(false);
    expect(await allocationReady(true)).toBe(false);
    expect(await allocationReady(true)).toBe(true);
    window.nekko.getSettings = vi.fn().mockResolvedValue({ experimental: { fleet: false } });
    expect(await allocationReady(true)).toBe(false);
  });
  it('leaves a prompt another window queued where it is', () => {
    const mine = JSON.parse(localStorage.getItem('fleet:p') ?? '{}');
    localStorage.setItem('fleet:p', JSON.stringify({ ...mine, queue: [{ id: 'q9', sessionId: 's9', text: 'from another window', effort: 'Quick', at: 1 }] }));
    useFleet.getState().follow({ preference: 'Personal', hosts: {} });
    expect(readSaved('p')).toMatchObject({ preference: 'Personal', queue: [{ id: 'q9' }] });
  });
  it('goes back to what is saved when a change is refused', async () => {
    const saved = { preference: 'Balanced' as const, hosts: { x: { model: 'm', tier: 'Quick' as const, dedicated: false } } };
    useStore.setState({ settings: { fleetAllocation: saved } as never });
    useFleet.getState().follow(saved);
    refuse = true;
    useFleet.getState().setHost('x', { tier: 'Heavy' });
    await allocationReady();
    expect(useFleet.getState().hosts.x.tier).toBe('Quick');
  });
});
