// Evidence fixture for the engine check on model install (#4170).
//   - #engine-card: the real Model server card (EngineSection) over a stub bridge: the
//     engine is at b12969 and one model's check failed at b12969. Built against this
//     branch it shows the newest-release offer; built against main (NEKKO_TEST_SOURCE)
//     it is the before, which has no check and so says nothing.
//   - #download-group-before / #download-group-after: the real download rows for a
//     model install, without and with the engine update the check starts.
//
// Run via layout-evidence-integration.cjs with NEKKO_LAYOUT_SANDBOX=engine-evidence-sandbox.cjs
// and NEKKO_LAYOUT_FIXTURE=engine-evidence-fixture.tsx.

// Minimal chrome bridge, for modules that call chrome.ts
(window as any).nekkoChrome = {
  platform: 'win32', titleBarHeight: 0,
  setTitleBarOverlay: () => {}, serviceControl: async () => ({}),
  reportNotificationVisibility: () => {},
  displays: {
    displayId: null, list: async () => null,
    onChange: () => () => {}, onPlaced: () => () => {},
    go: async () => 'ok', report: () => {}, claim: async () => 'main',
    toggle: async () => null, setPlacement: async () => null,
    toggleDesktop: async () => null, setSpacesMode: async () => null,
  },
};
// The bridge the card and the download rows call. Network-free: every answer is local.
const GB = 1024 ** 3;
(window as any).nekko = {
  engineCancelDownload: async () => {},
  engineDismissDownload: async () => {},
  engineStatus: async () => ({
    install: { binPath: 'C:\fixture\engine\win-x64-cuda\llama-server.exe', version: 'b12969', source: 'managed', backend: 'cuda', buildId: 'win-x64-cuda', available: [] },
    running: true, resident: [], loading: [], log: [],
    settings: { port: 11500, autoStart: true, autoload: [], bind: 'local' },
    memory: { kind: 'vram', budgetBytes: 32 * GB },
  }),
  engineModels: async () => [{
    id: 'vision/unsloth_Qwen4-35B-A3B-GGUF/Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002',
    name: 'Qwen4-35B-A3B', path: 'C:\fixture\models\Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf',
    sizeBytes: 11.1 * GB, addedAt: 1, managed: true, loaded: false, modality: 'vision', format: 'gguf',
    engineReads: { version: 'b12969', ok: false, reason: "This engine build doesn't know this model's tokenizer, so the model is newer than the engine." },
  }],
  engineDownloads: async () => [],
  // What the rest of the card reads: nothing to show in this view.
  appConfigStatus: async (app: string) => ({ app, label: app, file: '', exists: false, actions: [], applied: {}, modelServer: { running: true, models: 1 } }),
  engineFolders: async () => ({ folders: [{ id: 'nekko', path: 'C:\\fixture\\models', enabled: true, primary: true, exists: true, modelCount: 1, sizeBytes: 11.1 * GB }], suggestions: [] }),
  machineRecommendations: async () => null,
  decisionsStatus: async () => null,
  engineCatalog: async () => [],
  decisionsCatalog: async () => [],
  decisionsModels: async () => [],
  listProviders: async () => [],
  onDownloadsUpdated: () => () => {},
  engineInstall: async () => ({ ok: true }),
  engineInstallLatest: async () => ({ ok: true }),
  engineSettingsSave: async () => ({ ok: true }),
  runtimeStart: async () => ({ ok: true }),
  runtimeStop: async () => ({ ok: true }),
};

import { createRoot } from 'react-dom/client';
import React, { useEffect, useState } from 'react';
import { DownloadRows } from '../src/renderer/components/engine/DownloadsPanel.js';
import { groupDownloads } from '../src/renderer/components/engine/downloadGroups.js';
import { EngineSection } from '../src/renderer/components/engine/EngineSection.js';
import type { DownloadJob } from '@nekko-agent/shared';
import '../src/renderer/styles.css';

// --- synthetic data ---

const GROUP = 'g-evidence-123';

/** The model's file has landed: the check runs only once every file of the group is done. */
const MODEL_JOB: DownloadJob = {
  id: GROUP,
  kind: 'model',
  label: 'Qwen3-4B',
  target: 'acme_qwen3-4b',
  group: GROUP,
  groupLabel: 'Qwen3 4B · Q4_K_M',
  file: 'qwen3-4b-Q4_K_M.gguf',
  state: 'done',
  receivedBytes: 2400 * 1024 * 1024,
  totalBytes: 2400 * 1024 * 1024,
  startedAt: Date.now() - 245_000,
};

/** The engine update the check started, downloading inside the model's group, as the daemon names it. */
const ENGINE_JOB: DownloadJob = {
  id: 'engine:llama:win-x64-cuda',
  kind: 'engine',
  label: 'llama.cpp b12969',
  target: 'win-x64-cuda',
  group: GROUP,
  groupLabel: 'Updating the engine for Qwen3 4B',
  file: 'llama-b12969-bin-win-cuda-13.5-x64.zip',
  role: 'Engine update',
  state: 'downloading',
  receivedBytes: 96 * 1024 * 1024,
  totalBytes: 224 * 1024 * 1024,
  bytesPerSecond: 24 * 1024 * 1024,
  startedAt: Date.now() - 4_000,
};

// --- evidence components ---

/** Download group showing only the model file (before state: engine not included). */
function ModelGroupOnly() {
  const groups = groupDownloads([MODEL_JOB]);
  return <DownloadRows groups={groups} onChanged={() => {}} />;
}

/** Download group showing model + engine update step (after state). */
function ModelGroupWithEngine() {
  const groups = groupDownloads([MODEL_JOB, ENGINE_JOB]);
  return <DownloadRows groups={groups} onChanged={() => {}} />;
}

// --- root ---

function Root() {
  const [hash, setHash] = useState(location.hash || '#engine-card');

  useEffect(() => {
    const handler = () => setHash(location.hash);
    window.addEventListener('hashchange', handler);
    return () => window.removeEventListener('hashchange', handler);
  }, []);

  return (
    <div style={{ padding: '24px', maxWidth: '760px' }} data-evidence-root>
      {hash === '#engine-card' && <EngineSection onProvidersChanged={() => {}} onOpenModel={() => {}} />}
      {hash === '#download-group-before' && (
        <>
          <p className="mb-3 text-xs text-ink-faint">Before: the install reads as finished, and the model fails later at load</p>
          <ModelGroupOnly />
        </>
      )}
      {hash === '#download-group-after' && (
        <>
          <p className="mb-3 text-xs text-ink-faint">After: the engine update downloads inside the model's install</p>
          <ModelGroupWithEngine />
        </>
      )}
    </div>
  );
}

(async () => {
  await Promise.all([
    import('@fontsource-variable/geist' as any),
    import('@fontsource-variable/geist-mono' as any),
  ]);
  document.documentElement.dataset.theme = 'dark';
  createRoot(document.getElementById('root')!).render(React.createElement(Root));
})();
