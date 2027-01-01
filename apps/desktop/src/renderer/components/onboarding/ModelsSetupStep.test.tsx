// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { STARTER_MODES, type DownloadJob } from '@nekko-agent/shared';
import { accountKey, ModelsSetupStep } from './ModelsSetupStep.js';
import { localOnlyDefault, startsOffline } from './offlineDefault.js';
import { downloadedAs, useModelsSetup, type LocalPick } from './modelsSetup.js';

vi.mock('../../store.js', () => {
  const state = { providers: [] as unknown[], refreshProviders: vi.fn(async () => {}), selectProvider: vi.fn(async () => {}) };
  return { useStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state, setState: vi.fn() }) };
});

it.each([['left alone', false], ['ticked', true]])('asks before a failed local model moves new chats to the cloud: %s', async (_, tick) => {
  const { useStore } = await import('../../store.js');
  const pick = { key: 'test/gguf:Q4', repo: 'test/gguf', quant: 'Q4', files: ['test.gguf'], name: 'Test model', job: 'Everyday help' } as LocalPick;
  const updateSettings = vi.fn(async () => ({}));
  useStore.getState().providers.push({ id: 'c1', kind: 'claude-code', account: { signedIn: true, email: 'a@example.com', name: 'Work', plan: 'team' } } as never);
  useStore.getState().providers.push({ id: 'other', kind: 'openai' } as never);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('nekko', {
    listProviders: async () => useStore.getState().providers,
    getClaudeCodeStatus: vi.fn(async () => ({ installed: true, loggedIn: true, email: 'a@example.com', orgName: 'Work', subscriptionType: 'team' })),
    engineModels: async () => [], engineFolders: async () => null, machineRecommendations: async () => null, probeProviders: async () => [],
    engineStatus: async () => ({ install: { binPath: '/engine', recommended: { id: 'new' } } }),
    engineDownloads: async () => [], onDownloadsUpdated: () => () => {}, engineCatalogModel: async () => null,
    engineDownloadModel: async () => ({ ok: false, message: 'Not enough disk space.' }),
    updateSettings,
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const commitRef: React.MutableRefObject<(() => Promise<void | boolean>) | null> = { current: null };
  try {
    useModelsSetup.setState({ picks: [pick], known: { found: [], servers: [] }, startOn: 'local' });
    await act(async () => root.render(<ModelsSetupStep commitRef={commitRef} />));
    await act(async () => { await commitRef.current?.(); });
    const cloud = host.querySelector<HTMLButtonElement>('[data-start-on-option="cloud"]');
    expect(cloud).not.toBeNull();
    if (tick) await act(async () => cloud!.click());
    if (tick) {
      vi.mocked(window.nekko.getClaudeCodeStatus).mockRejectedValueOnce(new Error('offline'));
      await act(async () => { expect(await commitRef.current?.()).toBe(false); });
      vi.mocked(window.nekko.getClaudeCodeStatus).mockResolvedValueOnce({ installed: true, loggedIn: true, email: 'other@example.com' } as never);
      await act(async () => { expect(await commitRef.current?.()).toBe(false); });
      for (const fields of [{ orgName: 'Other', subscriptionType: 'team' }, { orgName: 'Work', subscriptionType: 'enterprise' }, {}]) {
        vi.mocked(window.nekko.getClaudeCodeStatus).mockResolvedValueOnce({ installed: true, loggedIn: true, email: 'a@example.com', ...fields } as never);
        await act(async () => { expect(await commitRef.current?.()).toBe(false); });
      }
      const consent = useModelsSetup.getState().startOnCloud;
      vi.mocked(window.nekko.getClaudeCodeStatus).mockImplementationOnce(async () => {
        useModelsSetup.getState().setStartOn('local');
        return { installed: true, loggedIn: true, email: 'a@example.com', orgName: 'Work', subscriptionType: 'team' } as never;
      });
      await act(async () => { expect(await commitRef.current?.()).toBe(false); });
      expect(updateSettings).not.toHaveBeenCalled();
      await act(async () => useModelsSetup.getState().setStartOn('cloud', consent));
      // Someone else signed in under the same provider: the yes does not carry over.
      const [mine] = useStore.getState().providers.splice(0, 1, { id: 'c1', kind: 'claude-code', account: { signedIn: true, email: 'b@example.com', orgId: 'o2' } } as never);
      await act(async () => { expect(await commitRef.current?.()).toBe(false); });
      expect(updateSettings).not.toHaveBeenCalled();
      useStore.getState().providers.splice(0, 1, mine);
    }
    await act(async () => { expect(await commitRef.current?.()).toBe(true); });
    expect(updateSettings.mock.calls).toEqual(tick
      ? [[{ defaultProviderId: 'c1', defaultSavedModeId: 'cloud', defaultSessionOptions: { autoModel: true, autoProviderSwitch: false, offline: false, cloudOnly: true } }]]
      : [[{ defaultSavedModeId: 'local', defaultProviderId: '', defaultModelId: '' }]]);
  } finally {
    act(() => root.unmount());
    useModelsSetup.getState().reset();
    downloadedAs.delete(pick.key);
    useStore.getState().providers.splice(0, 2);
    vi.unstubAllGlobals();
  }
});

it('starts new chats on this computer even when Local only was changed or deleted', () => {
  expect(localOnlyDefault(null)).toEqual({ defaultSavedModeId: 'local' });
  const edited = STARTER_MODES.map((m) => (m.id === 'local' ? { ...m, options: { ...m.options, offline: false } } : m));
  // A mode of the person's own can hold the id setup would use.
  const theirs = [{ ...edited[0], id: 'this-computer', name: 'Mine', options: { ...edited[0].options, offline: false } }];
  for (const savedModes of [[], edited, theirs]) {
    const next = localOnlyDefault({ savedModes } as never);
    expect(next.savedModes?.slice(0, -1), 'the person’s own modes stay').toEqual(savedModes);
    expect(next.savedModes?.at(-1)).toMatchObject({ id: next.defaultSavedModeId, options: { offline: true } });
    expect(localOnlyDefault({ savedModes: next.savedModes } as never), 'added once').toEqual({ defaultSavedModeId: next.defaultSavedModeId });
    expect(startsOffline({ savedModes: next.savedModes, defaultSavedModeId: next.defaultSavedModeId } as never), 'Make it yours shows internet off').toBe(true);
  }
});

it('stays on Ready when Local only could not be saved, and asks again for another cloud account', async () => {
  const { useStore } = await import('../../store.js');
  const pick = { key: 'test/gguf:Q4', repo: 'test/gguf', quant: 'Q4', files: ['test.gguf'], name: 'Test model', job: 'Everyday help' } as LocalPick;
  const engineDownloadModel = vi.fn(async () => ({ ok: false, message: 'Not enough disk space.' }));
  const updateSettings = vi.fn(async () => { throw new Error('The disk is full.'); });
  useStore.getState().providers.push({ id: 'c1', kind: 'claude-code', account: { signedIn: true, email: 'a@example.com', name: 'Work', plan: 'team' } } as never);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('nekko', {
    listProviders: async () => useStore.getState().providers,
    getClaudeCodeStatus: vi.fn(async () => ({ installed: true, loggedIn: true, email: 'a@example.com', orgName: 'Work', subscriptionType: 'team' })),
    engineModels: async () => [], engineFolders: async () => null, machineRecommendations: async () => null, probeProviders: async () => [],
    engineStatus: async () => ({ install: { binPath: '/engine', recommended: { id: 'new' } } }),
    engineDownloads: async () => [], onDownloadsUpdated: () => () => {}, engineCatalogModel: async () => null,
    engineDownloadModel,
    updateSettings,
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const commitRef: React.MutableRefObject<(() => Promise<void | boolean>) | null> = { current: null };
  try {
    useModelsSetup.setState({ picks: [pick], known: { found: [], servers: [] }, startOn: 'cloud', startOnCloud: 'c0||' });
    await act(async () => root.render(<ModelsSetupStep commitRef={commitRef} />));
    await act(async () => { await commitRef.current?.(); });
    await act(async () => { await expect(commitRef.current?.()).rejects.toThrow('The disk is full.'); });
    expect(updateSettings).toHaveBeenCalledWith({ defaultSavedModeId: 'local', defaultProviderId: '', defaultModelId: '' });
    expect(host.querySelector('[data-models-step="ready"]')).not.toBeNull();
    // The cloud, chosen and not saved, is the same.
    await act(async () => host.querySelector<HTMLButtonElement>('[data-start-on-option="cloud"]')!.click());
    await act(async () => { await expect(commitRef.current?.()).rejects.toThrow('The disk is full.'); });
    expect(updateSettings).toHaveBeenLastCalledWith({ defaultProviderId: 'c1', defaultSavedModeId: 'cloud', defaultSessionOptions: { autoModel: true, autoProviderSwitch: false, offline: false, cloudOnly: true } });
    // Picked again and taken this time: the old refusal is gone.
    engineDownloadModel.mockResolvedValue({ ok: true, message: '' });
    await act(async () => useModelsSetup.setState({ picks: [] }));
    await act(async () => useModelsSetup.setState({ picks: [pick] }));
    expect(engineDownloadModel).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-failed]')).toBeNull();
  } finally {
    act(() => root.unmount());
    useModelsSetup.getState().reset();
    downloadedAs.delete(pick.key);
    useStore.getState().providers.pop();
    vi.unstubAllGlobals();
  }
});

it('reports an install refusal after Back and return', async () => {
  const pick = { key: 'test/gguf:Q4', repo: 'test/gguf', quant: 'Q4', files: ['test.gguf'], name: 'Test model', job: 'Everyday help' } as LocalPick;
  const engine: DownloadJob = { id: 'engine:llama:new', kind: 'engine', label: 'llama.cpp', target: 'new', state: 'queued', receivedBytes: 0, startedAt: 1 };
  const oldEngine: DownloadJob = { ...engine, id: 'engine:llama:old', state: 'failed', message: 'An older install failed.' };
  const weights: DownloadJob = { id: 'model:' + pick.key, kind: 'model', label: pick.name, target: pick.repo, state: 'done', receivedBytes: 10, totalBytes: 10, startedAt: 1 };
  let publishJobs: (jobs: DownloadJob[]) => void = () => {};
  let refuse!: () => void;
  const pending = new Promise<void>(resolve => { refuse = resolve; });
  const engineInstall = vi.fn(async () => { await pending; return { ok: false, message: 'Install refused' }; });
  const runtimeStart = vi.fn(async () => {});
  const updateSettings = vi.fn(async () => ({}));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('nekko', {
    engineInstall,
    engineModels: async () => [],
    engineFolders: async () => null,
    engineStatus: async () => ({ install: { recommended: { id: engine.target } } }),
    machineRecommendations: async () => null,
    probeProviders: async () => [],
    engineDownloads: async () => [oldEngine, engine],
    onDownloadsUpdated: (listener: typeof publishJobs) => { publishJobs = listener; return () => {}; },
    engineCatalogModel: async () => null,
    engineDownloadModel: async () => ({ ok: true }),
    runtimeStart,
    listModels: async () => [{ id: 'test', name: pick.name }],
    updateSettings,
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const commitRef: React.MutableRefObject<(() => Promise<void | boolean>) | null> = { current: null };
  try {
    useModelsSetup.setState({ picks: [pick], known: { found: [], servers: [] } });
    await act(async () => root.render(<ModelsSetupStep commitRef={commitRef} />));
    expect(engineInstall).toHaveBeenCalledWith(engine.target);

    await act(async () => root.render(null));
    await act(async () => root.render(<ModelsSetupStep commitRef={commitRef} />));
    await act(async () => refuse());
    expect(engineInstall).toHaveBeenCalledTimes(1);
    expect(useModelsSetup.getState().failures.engine).toBe('Install refused');
  } finally {
    act(() => root.unmount());
    useModelsSetup.getState().reset();
    downloadedAs.delete(pick.key);
    vi.unstubAllGlobals();
  }
});

it('shows a late engine install failure on Ready and does not save the downloaded model on Next', async () => {
  const pick = { key: 'test/gguf:Q4', repo: 'test/gguf', quant: 'Q4', files: ['test.gguf'], name: 'Test model', job: 'Everyday help' } as LocalPick;
  const engine: DownloadJob = { id: 'engine:llama:new', kind: 'engine', label: 'llama.cpp', target: 'new', state: 'queued', receivedBytes: 0, startedAt: 1 };
  const oldEngine: DownloadJob = { ...engine, id: 'engine:llama:old', state: 'failed', message: 'An older install failed.' };
  const weights: DownloadJob = { id: 'model:' + pick.key, kind: 'model', label: pick.name, target: pick.repo, state: 'done', receivedBytes: 10, totalBytes: 10, startedAt: 1 };
  let publishJobs: (jobs: DownloadJob[]) => void = () => {};
  const engineInstall = vi.fn(async () => ({ ok: true, message: 'Downloading.', jobId: engine.id }));
  const runtimeStart = vi.fn(async () => {});
  const updateSettings = vi.fn(async () => ({}));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('nekko', {
    engineInstall,
    engineModels: async () => [],
    engineFolders: async () => null,
    engineStatus: async () => ({ install: { recommended: { id: engine.target } } }),
    machineRecommendations: async () => null,
    probeProviders: async () => [],
    engineDownloads: async () => [oldEngine, engine],
    onDownloadsUpdated: (listener: typeof publishJobs) => { publishJobs = listener; return () => {}; },
    engineCatalogModel: async () => null,
    engineDownloadModel: async () => ({ ok: true }),
    runtimeStart,
    listModels: async () => [{ id: 'test', name: pick.name }],
    updateSettings,
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const commitRef: React.MutableRefObject<(() => Promise<void | boolean>) | null> = { current: null };
  try {
    useModelsSetup.setState({ picks: [pick], known: { found: [], servers: [] } });
    await act(async () => root.render(<ModelsSetupStep commitRef={commitRef} />));
    expect(engineInstall).toHaveBeenCalledWith(engine.target);

    await act(async () => { expect(await commitRef.current?.()).toBe(false); });
    expect(host.querySelector('[data-models-step="ready"]')).not.toBeNull();
    expect(host.textContent).toContain('still downloading');
    expect(host.querySelector('[data-failed]')).toBeNull();

    await act(async () => { expect(await commitRef.current?.()).toBe(true); });
    expect(runtimeStart).not.toHaveBeenCalled();
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ defaultSavedModeId: 'local' }));
    await act(async () => publishJobs([oldEngine, { ...engine, state: 'failed', message: 'Could not unpack the engine' }, weights]));
    expect(host.querySelector('[data-failed]')?.textContent).toContain('Could not unpack the engine.');
    expect(host.textContent).not.toContain('I’m ready to run!');

    await act(async () => { expect(await commitRef.current?.()).toBe(true); });
    expect(runtimeStart).not.toHaveBeenCalled();
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ defaultSavedModeId: 'local' }));
  } finally {
    act(() => root.unmount());
    useModelsSetup.getState().reset();
    downloadedAs.delete(pick.key);
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('probes a server without engine status (with local pick: %s)', async (mixed) => {
  const { useStore } = await import('../../store.js');
  const config = { id: 'box', kind: 'ollama', baseUrl: 'http://localhost:11434' } as never;
  useStore.getState().providers.push(config);
  const updateSettings = vi.fn(async () => ({}));
  const testProvider = vi.fn(async () => ({ ok: true, message: '' }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('nekko', {
    engineModels: async () => [], engineFolders: async () => null, machineRecommendations: async () => null, probeProviders: async () => [],
    engineStatus: async () => { throw new Error('unavailable'); }, engineDownloads: async () => [], onDownloadsUpdated: () => () => {},
    testProvider, updateSettings,
  });
  const root = createRoot(document.createElement('div'));
  const commitRef: React.MutableRefObject<(() => Promise<void | boolean>) | null> = { current: null };
  try {
    useModelsSetup.setState({ picks: mixed ? [{ key: 'local', name: 'Local', files: ['local.gguf'], repo: 'test', quant: 'Q4' } as never] : [], known: { found: [], servers: [{ id: 'box', label: 'Box', baseUrl: 'http://localhost:11434', config }] } });
    await act(async () => root.render(<ModelsSetupStep commitRef={commitRef} />));
    expect(testProvider).toHaveBeenCalledWith('box');
    await act(async () => { await commitRef.current?.(); });
    await act(async () => { expect(await commitRef.current?.()).toBe(true); });
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ defaultProviderId: 'box' }));
  } finally {
    act(() => root.unmount());
    useModelsSetup.getState().reset();
    useStore.getState().providers.pop();
    vi.unstubAllGlobals();
  }
});

it('requires fresh consent when OpenRouter replaces the connection under the same id', () => {
  const provider = { id: 'same', kind: 'openrouter' as const, label: 'OpenRouter', enabled: true, baseUrl: 'https://openrouter.ai/api/v1' };
  expect(accountKey({ ...provider, tokenKey: 'connection-a' })).not.toBe(accountKey({ ...provider, tokenKey: 'connection-b' }));
});
it('ignores an older probe after Back and return to two servers', async () => {
  const { useStore } = await import('../../store.js');
  const config = { id: 'box', kind: 'ollama', baseUrl: 'http://localhost:11434' } as never;
  const other = { id: 'other', kind: 'ollama', baseUrl: 'http://localhost:11435' } as never;
  useStore.getState().providers.push(config, other);
  const updateSettings = vi.fn(async () => ({}));
  let finish!: () => void;
  const slow = new Promise<void>(resolve => { finish = resolve; });
  const testProvider = vi.fn(async (id: string) => ({ ok: id === 'box', message: 'Unavailable' }))
    .mockImplementationOnce(async () => { await slow; return { ok: true, message: '' }; });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('nekko', {
    engineModels: async () => [], engineFolders: async () => null, machineRecommendations: async () => null, probeProviders: async () => [],
    engineStatus: async () => { throw new Error('unavailable'); }, engineDownloads: async () => [], onDownloadsUpdated: () => () => {},
    testProvider, updateSettings,
  });
  const root = createRoot(document.createElement('div'));
  const commitRef: React.MutableRefObject<(() => Promise<void | boolean>) | null> = { current: null };
  try {
    useModelsSetup.setState({ picks: [], known: { found: [], servers: [
      { id: 'box', label: 'Box', baseUrl: 'http://localhost:11434', config },
      { id: 'other', label: 'Other', baseUrl: 'http://localhost:11435', config: other },
    ] } });
    await act(async () => root.render(<ModelsSetupStep commitRef={commitRef} />));
    await act(async () => root.render(null));
    await act(async () => root.render(<ModelsSetupStep commitRef={commitRef} />));
    await act(async () => finish());
    expect(testProvider.mock.calls.map(([id]) => id)).toEqual(['box', 'box', 'other']);
    expect(useModelsSetup.getState().failures['server:other']).toBe('Unavailable');
    await act(async () => { await commitRef.current?.(); });
    await act(async () => { expect(await commitRef.current?.()).toBe(true); });
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ defaultProviderId: 'box' }));
  } finally {
    act(() => root.unmount());
    useModelsSetup.getState().reset();
    useStore.getState().providers.splice(-2);
    vi.unstubAllGlobals();
  }
});
