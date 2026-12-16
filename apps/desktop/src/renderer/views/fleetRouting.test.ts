import { expect, it, vi } from 'vitest';
import type { NekkoApi } from '@nekko-agent/shared';
import { choose, dispatch, estimate, here, type Host } from './fleetRouting.js';

const small: Host = { id: here, name: 'Laptop', model: 'a', tier: 'Quick', dedicated: false };
const server: Host = { id: 'box', name: 'Server', model: 'b', tier: 'Heavy', dedicated: true };
const idle = { chatActive: false, userActive: false, strain: [] };
function fixture(activity: unknown = idle) {
  return {
    listComputers: async () => [{ id: 'box', read: true, change: true, state: 'online' }],
    engineStatus: async () => ({ running: true, resident: [{ id: 'a' }] }),
    fleetActivity: async () => ({ ...idle, userActive: true }),
    computerEngineStatus: async () => ({ running: true, resident: [{ id: 'b' }] }),
    computerRead: vi.fn(async () => activity),
    createSession: vi.fn(async () => ({ id: 'local' })),
    createSessionOn: vi.fn(async () => ({ id: '@box:s' })),
    sendChat: vi.fn(async () => {}),
  } as unknown as NekkoApi;
}
it('sizes work and protects the heavy host', () => {
  expect(['hello', 'compare solutions', 'refactor the codebase'].map(estimate)).toEqual(['Quick', 'Standard', 'Heavy']);
  expect(choose([server, small], 'Quick', 'Balanced')).toBe(small);
  expect(choose([small], 'Heavy', 'Personal')).toBeUndefined();
  expect(choose([{ ...small, tier: 'Standard' }, server], 'Standard', 'Dedicated')).toBe(server);
  expect(choose([{ ...small, tier: 'Heavy' }, server], 'Heavy', 'Personal')?.id).toBe(here);
});
it('keeps light work here during input', async () => {
  const api = fixture();
  expect((await dispatch(api, [small, server], 'hi', 'Quick', 'Balanced')).sessionId).toBe('local');
  expect(api.createSessionOn).not.toHaveBeenCalled();
});
it('sends one federated turn and probes without text', async () => {
  const api = fixture();
  await dispatch(api, [small, server], 'build it', 'Heavy', 'Balanced');
  expect(api.computerRead).toHaveBeenCalledWith('box', 'activity:state');
  expect(api.sendChat).toHaveBeenCalledWith({ sessionId: '@box:s', providerId: '@box:nekko-engine', modelId: 'b', text: 'build it' });
  expect(api.sendChat).toHaveBeenCalledTimes(1);
});
it.each([null, { ...idle, chatActive: true }, { ...idle, userActive: true }, { ...idle, strain: ['hot'] }])('skips unavailable hosts: %j', async activity => {
  const api = fixture(activity);
  await expect(dispatch(api, [server], 'hello', 'Quick', 'Dedicated')).rejects.toThrow('No suitable');
  expect(api.createSessionOn).not.toHaveBeenCalled();
});
it('does not replay uncertain sends', async () => {
  const api = fixture();
  vi.mocked(api.sendChat).mockRejectedValue(Error());
  await expect(dispatch(api, [server, small], 'hello', 'Quick', 'Balanced')).rejects.toThrow('before resending');
  expect(api.sendChat).toHaveBeenCalledTimes(1);
});
