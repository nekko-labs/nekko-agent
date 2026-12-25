import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@nekko-agent/shared';
import { __resetSessionCache, getCachedSession } from './sessionCache.js';

vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1280, addEventListener() {} };
});
const { useStore } = await import('./store.js');
const { initialChatBrain } = await import('./components/ChatPane.settings.js');
const created: Session = { id: 'new_chat', title: 'New chat', createdAt: 1, updatedAt: 1, messages: [], providerId: 'p', modelId: 'm' };

beforeEach(() => {
  __resetSessionCache();
  useStore.setState({ settingsLoaded: false, sessions: [], workspaces: [], activeWorkspaceId: null, activeProjectId: null, providers: [], models: [], activeProviderId: null, activeModelId: null });
});

describe('new-chat first frame', () => {
  it('selects the new chat on the wall in the current layout, its record already cached', async () => {
    window.nekko = { createSession: vi.fn().mockResolvedValue(created), listProviders: vi.fn().mockResolvedValue([{ id: 'p', kind: 'chatgpt', enabled: true }]), listModels: vi.fn().mockResolvedValue([]) } as unknown as typeof window.nekko;
    useStore.setState({ view: 'settings', focusRequest: null, settings: { workspaces: [] } as any });
    const open = vi.spyOn(useStore.getState(), 'openChatPane');
    try {
      await useStore.getState().newChat();
      expect(open).not.toHaveBeenCalled();
      expect(getCachedSession(created.id)).toBe(created);
      expect(useStore.getState().activeSessionId).toBe(created.id);
      expect(useStore.getState().view).toBe('command');
      expect(useStore.getState().focusRequest).toEqual({ sessionId: created.id, keepLayout: true });
      expect(useStore.getState().sessions[0]?.id).toBe(created.id);
    } finally { open.mockRestore(); useStore.setState({ settings: null }); }
  });
  it('caches image options rather than the unconfigured creation record', async () => {
    const image = { ...created, chatType: 'image' as const, imageParams: { modelId: 'image-model' } };
    window.nekko = {
      createSession: vi.fn().mockResolvedValue(created),
      setSessionOptions: vi.fn().mockResolvedValue(image),
    } as unknown as typeof window.nekko;
    const open = vi.spyOn(useStore.getState(), 'openChatPane').mockImplementation((id) => {
      expect(getCachedSession(id)).toBe(image);
    });
    try { await useStore.getState().newImageChat('image-model'); }
    finally { open.mockRestore(); }
  });
});

for (const inside of ['.composer', '.composer-drawer']) it(`lets go of the old message box (${inside}) before the new chat replaces it`, () => {
  const blur = vi.fn();
  class FakeElement { closest(selector: string) { return selector.split(',').map((s) => s.trim()).includes(inside) ? this : null; } blur() { blur(); } }
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('document', { activeElement: new FakeElement() });
  try {
    useStore.getState().showNewChat(created.id);
    expect(blur).toHaveBeenCalledOnce();
    expect(useStore.getState().activeSessionId).toBe(created.id);
  } finally { vi.unstubAllGlobals(); }
});

it('keeps an unchanged provider list, so nothing re-renders for it', async () => {
  const providers = [{ id: 'p', kind: 'chatgpt', enabled: true }];
  window.nekko = { listProviders: vi.fn().mockResolvedValue(structuredClone(providers)), listModels: vi.fn().mockResolvedValue([]) } as unknown as typeof window.nekko;
  useStore.setState({ providers: providers as any, models: [{ id: 'm' }] as any });
  await useStore.getState().refreshProviders();
  expect(useStore.getState().providers).toBe(providers);
  window.nekko.listProviders = vi.fn().mockResolvedValue([{ ...providers[0], enabled: false }]);
  await useStore.getState().refreshProviders();
  expect(useStore.getState().providers).not.toBe(providers);
  expect(useStore.getState().providers[0].enabled).toBe(false);
});

it('opens at once on a known provider while the provider list is still loading', async () => {
  const listProviders = vi.fn(() => new Promise(() => {}));
  window.nekko = { listProviders, createSession: vi.fn().mockResolvedValue(created) } as unknown as typeof window.nekko;
  useStore.setState({ providersLoaded: true, providers: [{ id: 'p', kind: 'chatgpt', enabled: true }] as any, activeSessionId: null });
  await useStore.getState().newChat();
  expect(useStore.getState().activeSessionId).toBe(created.id);
  expect(listProviders).toHaveBeenCalledOnce();
});

it.each(['empty', 'slow', 'failed'])('opens an editable chat while provider discovery is %s', async (catalog) => {
  const noModel = { ...created, providerId: undefined, modelId: undefined };
  const listProviders = vi.fn(async () => {
    if (catalog === 'slow') return new Promise(() => {});
    if (catalog === 'failed') throw new Error('Provider unavailable');
    return [];
  });
  window.nekko = { listProviders, createSession: vi.fn().mockResolvedValue(noModel) } as unknown as typeof window.nekko;
  await useStore.getState().newChat();
  expect(useStore.getState().view).toBe('command');
  expect(useStore.getState().activeSessionId).toBe(noModel.id);
  expect(getCachedSession(noModel.id)).toBe(noModel);
  expect(window.nekko.createSession).toHaveBeenCalledOnce();
});

it('opens a new chat on a connected provider when startup made the engine active', async () => {
  const engine = { id: 'nekko-engine', kind: 'llamacpp', enabled: true };
  const ollama = { id: 'ollama', kind: 'ollama', enabled: true };
  window.nekko = { listProviders: vi.fn().mockResolvedValue([engine, ollama]), listModels: vi.fn().mockResolvedValue([]) } as unknown as typeof window.nekko;
  useStore.setState({ settings: { workspaces: [] } as any });

  await useStore.getState().refreshProviders();

  expect(useStore.getState().activeProviderId).toBe('nekko-engine');
  expect(initialChatBrain(null, useStore.getState()).providerId).toBe('ollama');
});

describe('last explicit primary folder', () => {
  it('persists folders and No folder for startup restoration', async () => {
    const data = new Map<string, string>();
    Object.assign(globalThis, { localStorage: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) } });
    const { readLastFolder } = await import('./store.js');
    useStore.getState().setActiveProject('folder-b');
    expect(readLastFolder()).toBe('folder-b');
    useStore.getState().setActiveProject(null);
    expect(data.get('nekko.lastPrimaryFolder')).toBe('null');
    expect(readLastFolder()).toBeNull();
  });
  it('never selects the first folder on settings refresh', async () => {
    window.nekko = { getSettings: vi.fn().mockResolvedValue({ workspaces: [{ id: 'a' }] }) } as unknown as typeof window.nekko;
    const theme = vi.spyOn(useStore.getState(), 'applyTheme').mockImplementation(() => {});
    try {
      await useStore.getState().refreshSettings();
      expect(useStore.getState().activeProjectId).toBeNull();
      useStore.getState().setActiveProject('b');
      await useStore.getState().refreshSettings();
      expect(useStore.getState().activeProjectId).toBe('b');
    } finally { theme.mockRestore(); }
  });
  it('creates chats with the explicit default, including No folder', async () => {
    window.nekko = { createSession: vi.fn().mockResolvedValue(created), listProviders: vi.fn().mockResolvedValue([{ id: 'p', kind: 'chatgpt', enabled: true }]), listModels: vi.fn().mockResolvedValue([]) } as unknown as typeof window.nekko;
    useStore.getState().setActiveProject('b');
    await useStore.getState().newChat();
    expect(window.nekko.createSession).toHaveBeenLastCalledWith('b');
    useStore.setState({ settingsLoaded: true, settings: { workspaces: [] } as any });
    await useStore.getState().newChat();
    expect(window.nekko.createSession).toHaveBeenLastCalledWith(undefined);
    expect(useStore.getState().activeProjectId).toBe('b');
    useStore.getState().setActiveProject(null);
    await useStore.getState().newChat();
    expect(window.nekko.createSession).toHaveBeenLastCalledWith(undefined);
  });
});

it('explicit repository overrides active and saved default folders without changing them', async () => {
  window.nekko = { createSession: vi.fn().mockResolvedValue(created), listProviders: vi.fn().mockResolvedValue([{ id: 'p', kind: 'chatgpt', enabled: true }]), listModels: vi.fn().mockResolvedValue([]) } as unknown as typeof window.nekko;
  useStore.setState({ activeProjectId: 'a', settings: { workspaces: [{ id: 'a' }], defaultWorkspaceIds: ['a'] } as any });
  await useStore.getState().newChat('b');
  expect(window.nekko.createSession).toHaveBeenCalledWith('b');
  expect(useStore.getState().activeProjectId).toBe('a');
});


it('creates an unconfigured media session without inventing a model id', async () => {
  window.nekko = { createSession: vi.fn().mockResolvedValue(created), setSessionOptions: vi.fn().mockResolvedValue({ ...created, chatType: 'image' }) } as unknown as typeof window.nekko;
  await useStore.getState().newImageChat();
  expect(window.nekko.setSessionOptions).toHaveBeenCalledWith(created.id, expect.objectContaining({ chatType: 'image' }));
  const options = vi.mocked(window.nekko.setSessionOptions).mock.calls[0][1];
  expect(options.imageParams).not.toHaveProperty('modelId');
  expect(useStore.getState().view).toBe('command');
});

it('connects every starred folder and repository, and never fails on a folder that is gone (#5848)', async () => {
  const setSessionSupportingWorkspaces = vi.fn().mockResolvedValue({ ...created, workspaceId: 'a', supportingWorkspaceIds: ['repo'] });
  const createSession = vi.fn(async (id?: string) => { if (id === 'gone') throw new Error('Workspace not found'); return created; });
  window.nekko = { createSession, setSessionSupportingWorkspaces, listProviders: vi.fn().mockResolvedValue([]), listModels: vi.fn().mockResolvedValue([]) } as unknown as typeof window.nekko;
  useStore.setState({ settingsLoaded: true, activeProjectId: 'gone', settings: { workspaces: [{ id: 'a' }, { id: 'repo' }], defaultWorkspaceIds: ['a', 'repo'] } as any });
  await useStore.getState().newChat();
  expect(createSession).toHaveBeenLastCalledWith('a');
  expect(setSessionSupportingWorkspaces).toHaveBeenCalledWith(created.id, ['repo']);
  useStore.setState({ settings: { workspaces: [] } as any });
  await useStore.getState().newChat();
  expect(createSession).toHaveBeenLastCalledWith(undefined);
  expect(useStore.getState().view).toBe('command');
});
