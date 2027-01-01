// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FleetComputerView, OrgSummary } from '@nekko-agent/shared';

const org = (id: string, name: string, over: Partial<OrgSummary> = {}) => ({ id, name, role: 'owner', hasKey: true, sharing: true, ...over }) as OrgSummary;
const pc = (deviceId: string, name: string, over: Partial<FleetComputerView> = {}): FleetComputerView =>
  ({ deviceId, name, os: 'linux', arch: 'x64', appVersion: '1', models: [], online: true, seenAt: 1, you: false, verified: true, reach: 'ready', ...over });
const ME = 'aaaaaaaa-aaaa-4000-8000-000000000000', STUDIO = 'bbbbbbbb-bbbb-4000-8000-000000000000', PAIRED = 'cccccccc-cccc-4000-8000-000000000000';
const me = pc(ME, 'Mac', { you: true, reach: 'you' });
const studio = pc(STUDIO, 'Studio', { models: [{ id: 'q', label: 'Qwen 32B', runtime: 'llama' }] });
const dana = pc('dddd', 'Dana’s workstation', { reach: 'other-account', ownerEmail: 'dana@example.com', models: [{ id: 'l', label: 'Llama 70B', runtime: 'llama' }, { id: 'g', label: 'Gemma', runtime: 'llama' }] });

let orgs: OrgSummary[];
let lists: Record<string, () => Promise<unknown>>;
const account = { signedIn: true, account: { email: 'you@example.com', plan: 'pro' }, sync: { phase: 'idle', keyEpoch: 1, devices: [] } };
let status: unknown;
let onStatus: (s: unknown) => void;
const setSharing = vi.fn(async (orgId: string, on: boolean) => { orgs = orgs.map((o) => o.id === orgId ? { ...o, sharing: on } : o); return { orgId, sharing: on, state: 'online' }; });
Object.assign(window, { nekko: {
  cloudStatus: async () => status, onCloudStatus: (f: typeof onStatus) => { onStatus = f; return () => {}; },
  orgList: vi.fn(async () => ({ orgs, invites: [] })), fleetList: vi.fn((id: string) => lists[id]!()), fleetSetSharing: setSharing,
} });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { FleetComputers } = await import('./FleetComputers.js');
const { inScope, joinComputers, withList, withOrgs, NO_FLEETS } = await import('./orgComputers.js');

const rows = [{ id: 'here', name: 'This computer' }, { id: 'fbbbbbbbbbbb', name: 'Studio' }, { id: 'ab12cd34', name: 'Build box' }, { id: 'ff00ff00', name: 'Home mini' }]
  .map((r) => ({ ...r, online: true, kind: 'pc' as const, live: 'free' as const }));
const links = [{ id: 'fbbbbbbbbbbb' }, { id: 'ab12cd34', deviceId: PAIRED }, { id: 'ff00ff00' }] as never;
const ok = (orgId: string, ...computers: FleetComputerView[]) => async () => ({ orgId, orgKeyId: 1, computers });
let root: Root;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const draw = async () => { await act(async () => root.render(<FleetComputers rows={rows} links={links} onOpen={() => {}} />)); await settle(); };
const names = () => [...document.querySelectorAll('[data-row-title]')].map((e) => e.textContent);
const radios = () => [...document.querySelectorAll<HTMLElement>('[role=radio]')];
const pick = (word: string) => act(async () => radios().find((r) => r.textContent === word)!.click());
const press = (word: string) => act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === word)!.click());
const detail = (sel: string) => document.querySelector(`${sel} [data-row-detail]`)!.textContent;

beforeEach(() => {
  status = account;
  orgs = [org('n', 'Nekko Labs'), org('o', 'Opkalla', { sharing: false })];
  lists = { n: ok('n', me, studio, pc(PAIRED, 'Build box')), o: ok('o', studio, dana, pc(PAIRED, 'Build box')) };
  setSharing.mockClear();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); });

it('shows each computer once, naming every organization it is in', async () => {
  await draw();
  expect(names()).toEqual(['This computer', 'Studio', 'Build box', 'Home mini', 'Dana’s workstation']);
  expect(detail('[data-fleet-computer=fbbbbbbbbbbb]')).toContain('Nekko Labs · Opkalla ·');
  expect(detail('[data-fleet-computer=ab12cd34]')).toContain('Nekko Labs ·');
  expect(detail('[data-fleet-computer=ff00ff00]')).toContain('Only you ·');
  expect(detail('[data-fleet-listed=dddd]')).toBe('Opkalla · dana@example.com · Llama 70B +1');
  // Fleet doesn't send work to it, and its organization isn't told what it is doing.
  const row = document.querySelector('[data-fleet-listed=dddd]')!;
  expect(row.querySelector('input, button')).toBeNull();
  expect(row.textContent).toContain('Online');
});

it('narrows to one organization or to your own computers', async () => {
  await draw();
  expect(radios().map((r) => r.textContent)).toEqual(['All', 'Nekko Labs', 'Opkalla', 'Just me']);
  await pick('Opkalla');
  expect(names()).toEqual(['Studio', 'Build box', 'Dana’s workstation']);
  expect(document.querySelector('[data-fleet-computer=ab12cd34]')).not.toBeNull();
  expect(document.querySelector(`[data-fleet-listed="${PAIRED}"]`)).toBeNull();
  // Nothing in an organization's own list names another.
  expect(document.querySelector('[data-fleet-computer]')!.textContent).not.toContain('Nekko Labs');
  await pick('Just me');
  expect(names()).toEqual(['This computer', 'Studio', 'Build box', 'Home mini']);
});

it('has no filter with one organization, none, or signed out', async () => {
  orgs = [org('o', 'Opkalla')];
  await draw();
  expect(radios()).toEqual([]);
  expect(names()).toContain('Dana’s workstation');
  await act(async () => onStatus({ signedIn: false, account: null, sync: { phase: 'signed-out', devices: [] } }));
  await settle();
  expect(names()).toEqual(rows.map((r) => r.name));
  expect(document.querySelector('[data-fleet-orgs]')).toBeNull();
});

it('keeps the others when one organization fails or never answers', async () => {
  orgs = [...orgs, org('s', 'Slow')];
  lists.n = async () => { throw new Error('Nekko Cloud is not answering.'); };
  lists.s = () => new Promise(() => {});
  await draw();
  expect(names()).toContain('Dana’s workstation');
  const notes = () => [...document.querySelectorAll('[data-fleet-note]')].map((e) => e.textContent).join();
  expect(notes()).toContain('Nekko Labs');
  expect(notes()).toContain('Nekko Cloud is not answering.');
  // With an organization unread, nothing is called yours alone.
  expect(document.body.textContent).not.toContain('Only you');
  await pick('Opkalla');
  expect(notes()).not.toContain('not answering');
  await pick('All');
  lists.n = ok('n', studio);
  await press('Try again');
  await settle();
  expect(notes()).toBe('');
  expect(detail('[data-fleet-computer=fbbbbbbbbbbb]')).toContain('Nekko Labs · Opkalla');
});

it.each([
  [false, 'Computers need the org key, ask an admin.'],
  [true, "That organization wasn't found."],
])('drops old fleet details on access denial (held key: %s)', async (hasKey, error) => {
  orgs = [...orgs, org('s', 'Unavailable')];
  lists.s = async () => { throw new Error('Offline'); };
  await draw();
  expect(detail('[data-fleet-listed=dddd]')).toContain('dana@example.com · Llama 70B');
  // The org list still has the old membership/key state when the fleet read is denied.
  lists.o = async () => ({ orgId: 'o', orgKeyId: 1, hasKey, computers: [], error: 'Offline', accessDenied: false });
  await press('Try again');
  expect(detail('[data-fleet-listed=dddd]')).toContain('dana@example.com · Llama 70B');
  lists.o = async () => ({ orgId: 'o', orgKeyId: 1, hasKey, computers: [], error, accessDenied: true });
  await press('Try again');
  expect(document.body.textContent).not.toMatch(/Dana’s workstation|dana@example.com|Llama 70B/);
  expect(detail('[data-fleet-computer=fbbbbbbbbbbb]')).toContain('Nekko Labs ·');
  expect(document.body.textContent).toContain(error);
});

it('offers to add this computer, and shares nothing before a yes', async () => {
  await draw();
  await pick('Opkalla');
  await press('Add it');
  expect(document.body.textContent).toContain('Add this computer to Opkalla?');
  await press('Not now');
  expect(setSharing).not.toHaveBeenCalled();
  await press('Add it');
  await press('Add this computer');
  await settle();
  expect(setSharing.mock.calls).toEqual([['o', true]]);
  expect(document.querySelector('[data-fleet-note=join]')).toBeNull();
});

it('says why an organization without its key shows nothing', async () => {
  orgs = [orgs[0]!, org('o', 'Opkalla', { hasKey: false, sharing: false })];
  await draw();
  await pick('Opkalla');
  expect(names()).toEqual([]);
  expect([...document.querySelectorAll('[data-fleet-note]')].map((e) => e.getAttribute('data-fleet-note'))).toEqual(['key']);
});

it('keeps an organization’s last computers through a failure, and drops them on leaving', () => {
  let s = withList(withOrgs(NO_FLEETS, orgs), 'o', { fleet: { orgId: 'o', orgKeyId: 1, computers: [dana] }, error: '' });
  s = withList(s, 'o', { fleet: null, error: 'Offline' });
  expect(s.lists.o).toEqual([dana]);
  expect(s.errors).toEqual({ o: 'Offline' });
  expect(withList(s, 'o', { fleet: { orgId: 'o', orgKeyId: 1, computers: [] }, error: '' })).toMatchObject({ lists: { o: [] }, errors: {} });
  expect(withOrgs(s, [orgs[0]!])).toMatchObject({ lists: {}, errors: {} });
});

it('takes the word of the organization that sees a computer online', () => {
  const { listed } = joinComputers({ orgs, lists: { n: [pc('x', 'Box', { online: false })], o: [pc('x', 'Box')] } }, []);
  expect(listed).toMatchObject([{ online: true, orgIds: ['n', 'o'], mine: true }]);
  expect(inScope('mine', { orgIds: ['o'], mine: false })).toBe(false);
  expect(inScope('org:n', undefined)).toBe(false);
});
