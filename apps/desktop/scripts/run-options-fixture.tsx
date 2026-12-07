import React from 'react';
import { createRoot } from 'react-dom/client';
import { ModelDetail } from '../src/renderer/components/engine/ModelDetail.js';
import { FirstLocalModel } from '../src/renderer/components/engine/FirstLocalModel.js';
import { RecommendationList } from '../src/renderer/components/engine/RecommendedModels.js';
import recommendations from '../src/renderer/components/engine/recommendations.fixture.json';
import '../src/renderer/styles.css';

// The real ModelDetail (embedded, with its Ways to run section) and the real
// first-local-model preference step, over a synthetic bridge. The benchmarks
// feed is the nekko-bench results/index.json, handed in by the sandbox through
// fixture.setFeed() so no machine path lives in this file. The speed of each
// build (`machine:speedEstimates`) and the bandwidth scale for another GPU
// (`speedScale`) are what the daemon's estimator answers for an RTX 5090 and an
// RTX 4090 machine, handed in through fixture.setSpeeds().
// Run: NEKKO_LAYOUT_FIXTURE=run-options-fixture.tsx NEKKO_LAYOUT_SANDBOX=run-options-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs

const GB = 1e9;
const repo = 'lmstudio-community/Qwen3.8-27B-GGUF';
const gguf = { repo, revision: '5a7da681f60570ab5b439a587e912d2e5eddb582', file: 'Qwen3.8-27B-Q4_K_M.gguf', sizeBytes: 16_810_714_336 };
const dflash = { repo: 'z-lab/Qwen3.8-27B-DFlash2-GGUF', file: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf', sizeBytes: 1_143_006_816 };
const dspine = { repo: 'tencent/Qwen3.8-27B-DSpine-b16', sizeBytes: 4_051_834_182 };
const opt = (engine: string, drafter: string, label: string, extra?: object, runnable = true) => ({
  id: `qwen3.8-27b/${engine}/${drafter}`, model: 'qwen3.8-27b', engine, drafter, label, base: gguf, ...(extra ? { extra } : {}), runnable,
});
// The catalog's seven options (crates/nekko-engine/src/run_options.rs).
const OPTIONS = [
  opt('llama', 'none', 'Base'),
  opt('llama', 'mtp', 'Base + MTP (Nekko default)'),
  opt('llama', 'dflash2', 'Base + DFlash2', dflash),
  opt('flyx', 'mtp', 'Base + MTP (flyx)'),
  opt('flyx', 'dflash2', 'Base + DFlash2 (flyx)', dflash),
  opt('flyx', 'dspine', 'Base + DSpine', dspine),
  opt('basalt', 'pack', 'Basalt NVFP4 pack', { repo: 'basalt/pack', sizeBytes: 21_149_505_930 }, false),
];

type Mode = 'model-5090' | 'model-4090' | 'preference-5090' | 'preference-4090' | 'recs-5090';
let feedResolve: (f: unknown) => void = () => {};
const feedReady = new Promise((resolve) => { feedResolve = resolve; });
type Speeds = { speeds5090: unknown; speeds4090: unknown; scale4090: Record<string, number>; room5090: number; room4090: number; recs5090: unknown };
let speedsNow: Speeds | null = null;
let speedsResolve: (s: Speeds) => void = () => {};
const speedsReady = new Promise<Speeds>((resolve) => { speedsResolve = resolve; });
// Every build the repo publishes (sizes as published; Q8_0 from the feed's other repo).
const BUILDS = [
  { label: 'Q4_K_M', file: gguf.file, sizeBytes: gguf.sizeBytes, note: 'best balance of size and quality' },
  { label: 'Q6_K', file: 'Qwen3.8-27B-Q6_K.gguf', sizeBytes: 22_430_999_776 },
  { label: 'Q8_0', file: 'Qwen3.8-27B-Q8_0.gguf', sizeBytes: 29_050_000_000 },
];
const state = {
  mode: 'model-5090' as Mode,
  calls: [] as unknown[][],
  setFeed: (f: unknown) => feedResolve(f),
  setSpeeds: (s: Speeds) => { speedsNow = s; speedsResolve(s); },
  render: () => {},
};

const recs = (recommendations as unknown as Record<string, any>).rtx4060;
const known: Record<string, unknown> = {
  engineCatalogDetail: async (id: string) => ({
    id, name: 'Qwen3.8-27B', owner: 'lmstudio-community', tags: ['chat', 'code', 'reasoning'], parameterSize: '27B',
    summary: 'A 27 billion parameter model for chat, code and reasoning.', license: 'apache-2.0', downloads: 184_000, likes: 640,
    updatedAt: Date.parse('2026-11-20'), quants: BUILDS,
  }),
  engineCatalogChecks: async () => ({}),
  engineDownloads: async () => [],
  engineModels: async () => (state.mode.startsWith('preference')
    ? [{ id: repo, name: 'Qwen3.8-27B', path: `/models/${recs.tasks[0].pick.files[0]}`, sizeBytes: gguf.sizeBytes, addedAt: 0 }]
    : []),
  engineStatus: async () => ({
    install: { binPath: '/engine/llama-server', backend: 'cuda', version: 'b12751' }, running: false, resident: [], log: [], port: 0, settings: {},
    // flyx is not installed; Nekko's own llama.cpp is.
    engines: [
      { id: 'llama', name: 'llama.cpp', detail: '', state: 'usable', runtime: 'llama', installed: true, inUse: true },
      { id: 'flyx', name: 'flyx', detail: '', state: 'usable', runtime: 'flyx', installed: false },
    ],
  }),
  engineInstallPreview: async (runtime: string) => (runtime === 'flyx' ? { runtime, version: 'v0.2.3', sizeBytes: 60 * 1024 ** 2, files: [], build: {} } : null),
  engineRunOptions: async () => OPTIONS,
  engineSettingsSave: async (patch: unknown) => { state.calls.push(['engineSettingsSave', patch]); return {}; },
  engineDownloadRunOption: async (id: string) => { state.calls.push(['engineDownloadRunOption', id]); return { ok: true, message: 'Queued.' }; },
  machineRecommendations: async () => recs,
  machineSpeedEstimates: async () => {
    const s = await speedsReady;
    return state.mode.endsWith('4090') ? s.speeds4090 : s.speeds5090;
  },
  benchResults: async () => {
    const feed = await feedReady;
    const on4090 = state.mode.endsWith('4090');
    const s = await speedsReady;
    return { source: 'cached', fetchedAt: Date.now(), hardwareClass: on4090 ? 'nvidia-rtx-4090' : 'nvidia-rtx-5090', feed, speedScale: on4090 ? s.scale4090 : {}, gpuRoomBytes: on4090 ? s.room4090 : s.room5090 };
  },
};
// Anything else the components call resolves to nothing; `on*` subscriptions return an unsubscribe.
Object.assign(window, {
  fixture: state,
  nekko: new Proxy(known, {
    get: (t, k: string) => (k in t ? t[k] : k.startsWith('on') ? () => () => {} : async () => undefined),
  }),
});

const root = createRoot(document.getElementById('root')!);
const render = () => root.render(
  <main className="bg-paper min-h-screen p-5 text-ink">
    {state.mode === 'recs-5090' ? (
      // Best for this machine, as the daemon answers it for an RTX 5090 (the estimator's own answer).
      speedsNow && <RecommendationList recs={{ ...(speedsNow.recs5090 as any), nudges: [] }} models={[]} onDownload={() => {}} onRecheck={() => {}} />
    ) : state.mode.startsWith('model') ? (
      <ModelDetail key={state.mode} embedded modelId={repo} installed={[]} memory={{ kind: 'vram', budgetBytes: (state.mode.endsWith('4090') ? 24 : 32) * GB } as any} onBack={() => {}} onQueued={() => {}} />
    ) : (
      <FirstLocalModel key={state.mode} onShowAll={() => {}} />
    )}
  </main>,
);
state.render = render;
render();
