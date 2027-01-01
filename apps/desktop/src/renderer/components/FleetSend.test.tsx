// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { useFleet } from '../fleet.js';
import { useStore } from '../store.js';
import { cancelQueued, drainQueue, sendThroughFleet } from './FleetSend.js';

const idle = { chatActive: false, userActive: false, strain: [] };
let activity: Record<string, unknown> = { box: { ...idle, chatActive: true } };
const api = {
  getSettings: async () => ({ activeProfileId: 'p', experimental: { fleet: true }, fleetAllocation: { preference: 'Balanced', hosts: useFleet.getState().hosts } }),
  listComputers: async () => [{ id: 'box', read: true, change: true, state: 'online' }],
  engineStatus: async () => ({ running: false, resident: [] }),
  fleetActivity: async () => null,
  computerEngineStatus: async () => ({ running: true, resident: [{ id: 'm' }] }),
  computerRead: vi.fn(async (id: string) => activity[id]),
  createSession: vi.fn(),
  createSessionOn: vi.fn(async () => ({ id: '@box:new' })),
  sendChat: vi.fn(async () => {}),
  deleteSession: vi.fn(async () => {}),
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  activity = { box: { ...idle, chatActive: true } };
  (window as unknown as { nekko: unknown }).nekko = api;
  useStore.setState({ settings: {} as never, computers: [{ id: 'box', name: 'Box', state: 'online', read: true, change: true } as never], refreshSessions: async () => {}, swapChat: vi.fn(), pushToast: vi.fn() as never });
  useFleet.setState({ profile: null });
  useFleet.getState().load('p');
  useFleet.getState().setHost('box', { model: 'm', tier: 'Heavy', dedicated: true });
});

it('routes work for an organization with the experimental switch off', async () => {
  activity = { box: idle };
  useStore.setState({ hasFleet: true });
  const settings = vi.spyOn(api, 'getSettings').mockResolvedValueOnce({ ...(await api.getSettings()), experimental: { fleet: false } });
  try {
    useFleet.getState().enqueue({ sessionId: 's', text: 'organization', effort: 'Quick' });
    await drainQueue();
    expect(api.sendChat).toHaveBeenCalledOnce();
  } finally {
    settings.mockRestore();
    useStore.setState({ hasFleet: false });
  }
});

it('leaves queued work with its original profile on a switch during routing', async () => {
  activity = { box: idle };
  useFleet.getState().enqueue({ sessionId: 's', text: 'private', effort: 'Quick' });
  api.computerRead.mockImplementationOnce(async () => { useFleet.getState().load('other'); return idle; });
  await drainQueue();
  expect(api.sendChat).not.toHaveBeenCalled();
  useFleet.getState().load('p');
  expect(useFleet.getState().queue[0].text).toBe('private');
});

it('keeps the prompt queued when the daemon rejects the profile at creation', async () => {
  activity = { box: idle };
  api.createSessionOn.mockRejectedValueOnce(new Error('fleet-profile-changed'));
  useFleet.getState().enqueue({ sessionId: 's', text: 'private', effort: 'Quick' });
  await drainQueue();
  expect(api.createSessionOn).toHaveBeenCalledWith('box', undefined, 'p_personal');
  expect(api.sendChat).not.toHaveBeenCalled();
  expect(useFleet.getState().queue[0].text).toBe('private');
});

it('queues when no computer can handle it, then sends when one is available', async () => {
  const clear = vi.fn();
  expect(await sendThroughFleet({ sessionId: 's1', text: 'build it', attachments: 0, clear })).toBe(true);
  expect(clear).toHaveBeenCalled();
  expect(api.sendChat).not.toHaveBeenCalled();
  expect(useFleet.getState().queue.map((q) => q.text)).toEqual(['build it']);
  // A second prompt from the same chat waits for the first.
  expect(await sendThroughFleet({ sessionId: 's1', text: 'again', attachments: 0, clear })).toBe(false);

  await drainQueue();
  expect(api.sendChat).not.toHaveBeenCalled();
  activity = { box: idle };
  await drainQueue();
  expect(api.sendChat).toHaveBeenCalledTimes(1);
  expect(api.sendChat).toHaveBeenCalledWith({ sessionId: '@box:new', providerId: '@box:nekko-engine', modelId: 'm', text: 'build it' });
  expect(useFleet.getState().queue).toEqual([]);
  expect(useStore.getState().swapChat).toHaveBeenCalledWith('s1', '@box:new');
});

it('drops a queued prompt whose delivery is uncertain instead of resending it', async () => {
  await sendThroughFleet({ sessionId: 's1', text: 'build it', attachments: 0, clear: () => {} });
  activity = { box: idle };
  api.sendChat.mockRejectedValueOnce(Error('lost'));
  await drainQueue();
  await drainQueue();
  expect(api.sendChat).toHaveBeenCalledTimes(1);
  expect(useFleet.getState().queue).toEqual([]);
});

it('cancel gives the prompt back', async () => {
  await sendThroughFleet({ sessionId: 's1', text: 'build it', attachments: 0, clear: () => {} });
  expect(cancelQueued(useFleet.getState().queue[0].id)).toBe('build it');
  expect(useFleet.getState().queue).toEqual([]);
});

it('sizes each prompt by the router, never by a choice', async () => {
  await sendThroughFleet({ sessionId: 's1', text: 'refactor the codebase', attachments: 0, clear: () => {} });
  await sendThroughFleet({ sessionId: 's2', text: 'hello', attachments: 0, clear: () => {} });
  expect(useFleet.getState().queue.map((q) => q.effort)).toEqual(['Heavy', 'Quick']);
});

it('cleans up a blank chat when routing changes during creation', async () => {
  activity = { box: idle };
  api.createSessionOn.mockImplementationOnce(async () => { useFleet.getState().load('other'); return { id: 'blank' }; });
  await sendThroughFleet({ sessionId: 's', text: 'private', attachments: 0, clear: vi.fn() });
  expect(api.deleteSession).toHaveBeenCalledWith('blank', { onlyIfNoComposerDraft: true });
  expect(api.sendChat).not.toHaveBeenCalled();
});
