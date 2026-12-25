// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const nekko: Record<string, unknown> = {
  cloudStatus: async () => ({ signedIn: false, account: null }),
  createSession: vi.fn(async () => ({ id: 'job1' })),
};
Object.assign(window, { nekko });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { FleetGuide, choiceFor, whenOf } = await import('./FleetGuide.js');
const { goToGuide, openFleetSetup, useFleetGuide } = await import('./openFleetSetup.js');
const { useStore } = await import('../../store.js');
const { useFleet } = await import('../../fleet.js');
const { DEFAULT_HOURS } = await import('../../fleetHours.js');
const { loadDraft } = await import('../../composerDrafts.js');

const own = { id: 'studio', name: 'Studio', state: 'online', read: true, change: true, relayUrl: 'wss://relay.example.com' };
const found = [
  { id: 'here', name: 'This computer', online: true, models: ['llama3.2-3b'], activity: 'free' as const },
  { id: 'studio', name: 'Studio', online: true, models: ['qwen3-32b'], activity: 'free' as const },
];
function Guide({ list = found }: { list?: typeof found }) {
  const step = useFleetGuide((g) => g.step);
  return step ? <FleetGuide step={step} found={list} onClose={() => goToGuide(null)} /> : <p>closed</p>;
}

let root: Root;
const show = async (el: React.ReactElement) => { root = createRoot(document.body.appendChild(document.createElement('div'))); await act(async () => root.render(el)); };
const page = () => document.body.textContent ?? '';
/** The button that holds these words. */
const button = (words: string) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent!.includes(words)); if (!b) throw Error(`No button: ${words}`); return b; };
const click = (words: string) => act(async () => button(words).click());

beforeEach(() => {
  localStorage.clear();
  useStore.setState({ computers: [], refreshSessions: async () => {}, showNewChat: vi.fn(), setView: vi.fn() } as never);
  useFleet.setState({ hosts: {}, chosen: {}, profile: 'p' });
});
afterEach(async () => { await act(async () => root?.unmount()); document.body.replaceChildren(); });

it('says when a computer works with one choice', () => {
  expect(whenOf({ takesWork: true, model: 'm', role: 'Dedicated' })).toBe('always');
  expect(whenOf({ takesWork: true, model: 'm', role: 'Personal' })).toBe('idle');
  expect(whenOf({ takesWork: true, model: '', role: 'Dedicated' })).toBe('off');
  expect(whenOf({ takesWork: true, model: 'm', role: 'Dedicated', hours: DEFAULT_HOURS })).toBe('hours');
  expect(choiceFor('hours').hours).toEqual(DEFAULT_HOURS);
  expect(choiceFor('off')).toEqual({ takesWork: false });
  expect(choiceFor('idle')).toEqual({ takesWork: true, role: 'Personal' });
});

it('asks how computers connect until Fleet can run, and does not offer Nekko Cloud before it is open', async () => {
  goToGuide('open');
  await show(<Guide />);
  await click('Just me');
  expect(page()).toContain('How should they find each other?');
  expect(button('Nekko Cloud').disabled).toBe(true);
  expect(button('Your own server').getAttribute('aria-checked')).toBe('true');
});

it('with only this computer, asks for another instead of going on', async () => {
  goToGuide('computers');
  await show(<Guide list={found.slice(0, 1)} />);
  expect(page()).toContain('Bring in your other computer');
  await click('Finish later');
  expect(page()).toContain('closed');
});

it('sets each computer as shown, then types the first job into a chat on Fleet without sending it', async () => {
  useStore.setState({ computers: [own] } as never);
  goToGuide('parts');
  await show(<Guide />);
  expect(useFleet.getState().hosts).toEqual({});
  await click('Looks good');
  expect(useFleet.getState().hosts.studio).toMatchObject({ model: 'qwen3-32b', dedicated: true, tier: 'Heavy' });
  expect(useFleet.getState().hosts.here).toMatchObject({ dedicated: false, tier: 'Quick' });
  await click('Review my last commit');
  expect(page()).toBe('closed');
  expect(loadDraft('job1')?.text).toBe('Review my last commit');
  expect(useFleet.getState().chosen.job1).toBe(true);
});

it('keeps the hours a computer already has when setup runs again', async () => {
  useStore.setState({ computers: [own] } as never);
  useFleet.setState({ hosts: { studio: { model: 'qwen3-32b', tier: 'Heavy', dedicated: true, hours: DEFAULT_HOURS } } });
  goToGuide('parts');
  await show(<Guide />);
  expect(document.querySelector('[data-fleet-setup-computer=studio] [aria-checked=true]')!.textContent).toBe('Set hours');
  await click('Looks good');
  expect(useFleet.getState().hosts.studio.hours).toEqual(DEFAULT_HOURS);
});

it('a phone\'s request opens setup where it is, and only where Fleet is on', async () => {
  const setView = vi.fn(), pushToast = vi.fn();
  useStore.setState({ setView, pushToast, hasFleet: false, settings: { experimental: {} } } as never);
  openFleetSetup();
  expect(setView).not.toHaveBeenCalled();
  expect(pushToast).toHaveBeenCalledTimes(1);
  useStore.setState({ settings: { experimental: { fleet: true } } } as never);
  goToGuide('computers');
  openFleetSetup();
  expect(setView).toHaveBeenCalledWith('fleet');
  await show(<Guide />);
  expect(page()).toContain('Opened from your phone');
  expect(useFleetGuide.getState().step).toBe('computers');
  await act(async () => goToGuide(null));
  expect(useFleetGuide.getState().fromPhone).toBe(false);
});
