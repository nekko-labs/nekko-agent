// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const org = { id: 'o1', name: 'Acme', role: 'owner', hasKey: true, sharing: false, members: [{ userId: 'a', email: 'me@example.com', role: 'owner', you: true }], invites: [] };
let status: unknown, orgs: (typeof org)[], invites: unknown[];
const nekko: Record<string, unknown> = {
  cloudStatus: async () => status,
  onCloudStatus: () => () => {},
  orgList: async () => ({ orgs, invites }),
  orgGet: async (id: string) => orgs.find((o) => o.id === id),
  orgCreate: vi.fn(async (name: string) => { const made = { ...org, name }; orgs = [made]; return made; }),
  orgAcceptInvite: vi.fn(async () => { orgs = [{ ...org, role: 'member', hasKey: false }]; invites = []; return orgs[0]; }),
  fleetSetSharing: vi.fn(async (_id: string, on: boolean) => { orgs = orgs.map((o) => ({ ...o, sharing: on })); return orgs[0]; }),
  fleetList: async () => ({ computers: [] }),
};
Object.assign(window, { nekko });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { FleetGuide } = await import('./FleetGuide.js');
const { goToGuide, useFleetGuide } = await import('./openFleetSetup.js');
const { useStore } = await import('../../store.js');

const closed = vi.fn();
function Guide() {
  const step = useFleetGuide((g) => g.step);
  return step ? <FleetGuide step={step} found={[]} onClose={(to) => { closed(to); goToGuide(null); }} /> : <p>closed</p>;
}
let root: Root;
const setView = vi.fn();
const page = () => document.body.textContent ?? '';
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const show = async () => { root = createRoot(document.body.appendChild(document.createElement('div'))); await act(async () => root.render(<Guide />)); await settle(); };
const click = async (words: string) => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent!.includes(words));
  if (!b) throw Error(`No button: ${words}`);
  await act(async () => b.click()); await settle();
};

beforeEach(() => {
  localStorage.clear(); vi.clearAllMocks();
  status = { signedIn: true, account: { plan: 'pro' }, sync: { phase: 'idle', enabled: true } };
  orgs = []; invites = [];
  useStore.setState({ computers: [], setView } as never);
  goToGuide('open');
});
afterEach(async () => { await act(async () => root?.unmount()); document.body.replaceChildren(); });

it('sets up a team on the Fleet page: name it, share this computer, invite people', async () => {
  await show();
  await click('My team or company');
  expect(setView).not.toHaveBeenCalled();
  expect(page()).toContain('Name your fleet');
  const name = document.querySelector<HTMLInputElement>('[data-testid=org-create-name]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Acme');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Create fleet');
  expect(nekko.orgCreate).toHaveBeenCalledWith('Acme');
  expect(page()).toContain('Which computers join Acme?');
  expect(nekko.fleetSetSharing).not.toHaveBeenCalled();
  await click('Continue');
  expect(page()).toContain('Who is in Acme?');
  await click('Go to Fleet');
  expect(closed).toHaveBeenCalledWith('team');
});

it('someone who joins by invitation is not asked to share computers they cannot share yet', async () => {
  invites = [{ id: 'i1', orgId: 'o1', orgName: 'Acme', role: 'member' }];
  goToGuide('team');
  await show();
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid=org-invites] button')!.click());
  await settle();
  await click('Continue');
  expect(page()).toContain('Who is in Acme?');
});

it('signed out, offers sign-in here instead of a step that cannot work', async () => {
  status = { signedIn: false, account: null, sync: { phase: 'signed-out' } };
  goToGuide('people');
  await show();
  expect(document.querySelector('[data-fleet-team-gate=signed-out] [data-fleet-team-sign-in]')).not.toBeNull();
  expect(document.querySelector('[data-fleet-team-next]')).toBeNull();
  expect(setView).not.toHaveBeenCalled();
});
