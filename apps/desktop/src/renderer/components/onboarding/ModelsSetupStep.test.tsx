// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { DownloadJob } from '@nekko-agent/shared';
import { ModelsSetupStep } from './ModelsSetupStep.js';
import { downloadedAs, useModelsSetup, type LocalPick } from './modelsSetup.js';

vi.mock('../../store.js', () => {
  const state = { providers: [], refreshProviders: vi.fn(async () => {}) };
  return { useStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) };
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

    await act(async () => publishJobs([oldEngine, { ...engine, state: 'failed', message: 'Could not unpack the engine' }, weights]));
    expect(host.querySelector('[data-failed]')?.textContent).toContain('Could not unpack the engine.');
    expect(host.textContent).not.toContain('I’m ready to run!');

    await act(async () => { expect(await commitRef.current?.()).toBe(true); });
    expect(runtimeStart).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    useModelsSetup.getState().reset();
    downloadedAs.delete(pick.key);
    vi.unstubAllGlobals();
  }
});
