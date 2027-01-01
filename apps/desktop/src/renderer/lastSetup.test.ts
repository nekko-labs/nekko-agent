import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Session } from '@nekko-agent/shared';
import type { UiState } from './store.js';
import { forgetSetup, rememberSetup, startWithSetup } from './lastSetup.js';

const api = {
  createSession: vi.fn(async () => ({ id: 'here' })),
  createSessionOn: vi.fn(async () => ({ id: '@desk:new' })),
  setSessionSupportingWorkspaces: vi.fn(), setSessionOptions: vi.fn(),
};
const state = { computers: [{ id: 'desk', state: 'online', change: true, read: true }],
  computerCatalogs: { desk: { workspaces: [{ id: '@desk:a' }, { id: '@desk:b' }] } },
  settingsLoaded: true, settings: { workspaces: [{ id: 'local' }] } } as unknown as UiState;
const previous = { id: '@desk:old', workspaceId: '@desk:a', supportingWorkspaceIds: ['@desk:b', 'local'],
  providerId: '@desk:p', modelId: 'model', thinking: true, messages: [{ content: 'private' }] } as unknown as Session;

beforeEach(() => {
  vi.clearAllMocks();
  const storage = new Map();
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage), removeItem: storage.delete.bind(storage) });
  vi.stubGlobal('window', { nekko: api });
  api.setSessionOptions.mockResolvedValue(null);
});
afterEach(() => { vi.unstubAllGlobals(); });

it('restores only reusable options and folders on the sending computer', async () => {
  rememberSetup(previous);
  rememberSetup({ ...previous, id: 'private', incognito: true });
  await startWithSetup(state);
  expect(api.createSessionOn).toHaveBeenCalledWith('desk', '@desk:a');
  expect(api.setSessionSupportingWorkspaces).toHaveBeenCalledWith('@desk:new', ['@desk:b']);
  expect(api.setSessionOptions).toHaveBeenCalledWith('@desk:new', { providerId: '@desk:p', modelId: 'model', thinking: true }, { chatOnly: true });
});
it('starts here, with no old choices, once setup chose where chats start', async () => {
  rememberSetup(previous);
  forgetSetup();
  await startWithSetup(state);
  expect(api.createSessionOn).not.toHaveBeenCalled();
  expect(api.createSession).toHaveBeenCalled();
  expect(api.setSessionOptions).not.toHaveBeenCalled();
});
it('never applies remote options or folders to local fallback', async () => {
  rememberSetup(previous);
  await startWithSetup({ ...state, computers: [] });
  expect(api.createSession).toHaveBeenCalledWith(undefined);
  expect(api.setSessionOptions).not.toHaveBeenCalled();
});
it('skips deleted folders and remembers explicitly clearing them', async () => {
  rememberSetup({ id: 'old', workspaceId: 'gone', supportingWorkspaceIds: ['local'] } as Session);
  await startWithSetup(state);
  expect(api.createSession).toHaveBeenCalledWith('local');
  rememberSetup({ id: 'old' } as Session);
  await startWithSetup({ ...state, activeProjectId: 'local' });
  expect(api.createSession).toHaveBeenLastCalledWith(undefined);
});
