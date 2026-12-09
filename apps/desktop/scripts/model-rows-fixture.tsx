import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { ModelsWorkspace } from '../src/renderer/views/ModelsWorkspace';
import { Toasts } from '../src/renderer/components/Toasts';
import type { AppSettings, GpuFit, LocalModel } from '@nekko-agent/shared';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

Object.assign(window, { nekkoChrome: { platform: 'darwin', titleBarHeight: 38, setTitleBarOverlay: () => {} } });

const local = (id: string, data: Partial<LocalModel> & { gpuFit?: GpuFit }): LocalModel & { loaded: boolean; gpuFit?: GpuFit } => ({ id, path: `/fixture/${id}`, name: id, loaded: false, sizeBytes: 0, addedAt: 0, managed: true, ...data });
const initial = [
  local('gemma', { name: 'Gemma-4-E4B-Q4_K_M', parameterSize: '7.5B', quantization: 'Q4_K_M', modality: 'vision', hasProjector: true, sizeBytes: 5 * 1024 ** 3, addedAt: 500, gpuFit: 'full', maxContext: 262144 }),
  local('qwen', { name: 'Qwen3.5-9B-Q4_K_M', modality: 'chat', sizeBytes: 6.1 * 1024 ** 3, addedAt: 400, gpuFit: 'partial', managed: false, folderProvider: 'lmstudio' }),
  local('qwen-f16', { name: 'Qwen3.5-9B-F16', modality: 'chat', sizeBytes: 18 * 1024 ** 3, addedAt: 300, gpuFit: 'wont' }),
  local('flux', { name: 'FLUX.2-klein-4B', modality: 'image', sizeBytes: 3 * 1024 ** 3, addedAt: 200 }),
  local('bge', { name: 'BGE Small', parameterSize: '33M', modality: 'embedding', sizeBytes: 67 * 1024 ** 2, addedAt: 100, gpuFit: 'cpu', managed: false, folderProvider: 'lmstudio' }),
  local('qwen38', { name: 'Qwen3.8-27B-Q4_K_M', parameterSize: '27B', quantization: 'Q4_K_M', modality: 'chat', sizeBytes: 16_810_714_336, addedAt: 50, gpuFit: 'full', sourceRepo: 'lmstudio-community/Qwen3.8-27B-GGUF', path: '/fixture/Qwen3.8-27B-Q4_K_M.gguf' }),
];
// Qwen3.8-27B's ways to run (the pinned catalog's seven) and one nekko-bench website run on an RTX 5090.
const gguf = { repo: 'lmstudio-community/Qwen3.8-27B-GGUF', file: 'Qwen3.8-27B-Q4_K_M.gguf', sizeBytes: 16_810_714_336 };
const way = (engine: string, drafter: string, label: string, extra?: object, runnable = true) => ({ id: `qwen3.8-27b/${engine}/${drafter}`, model: 'qwen3.8-27b', engine, drafter, label, base: gguf, ...(extra ? { extra } : {}), runnable });
const dflash = { repo: 'z-lab/Qwen3.8-27B-DFlash2-GGUF', file: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf', sizeBytes: 1_143_006_816 };
const ways = [
  way('llama', 'none', 'Base'), way('llama', 'mtp', 'Base + MTP (Nekko default)'), way('llama', 'dflash2', 'Base + DFlash2', dflash),
  way('flyx', 'mtp', 'Base + MTP (flyx)'), way('flyx', 'dflash2', 'Base + DFlash2 (flyx)', dflash),
  way('flyx', 'dspine', 'Base + DSpine', { repo: 'tencent/Qwen3.8-27B-DSpine-b16', sizeBytes: 4_051_834_182 }),
  way('basalt', 'pack', 'Basalt NVFP4 pack', { repo: 'basalt/pack', sizeBytes: 21_149_505_930 }, false),
];
const measured: [string, number, number, number][] = [['llama/none', 73, 191, 497], ['llama/mtp', 182, 73, 425], ['llama/dflash2', 251, 49, 409], ['flyx/mtp', 319, 44, 500], ['flyx/dflash2', 308, 45, 556], ['flyx/dspine', 397, 35, 545]];
const feed = {
  schema: 'nekko-bench/1', generatedAt: '2026-12-01', models: {}, combos: {},
  results: measured.map(([combo, tps, site, watts]) => ({ combo: `qwen3.8-27b/${combo}`, hardware: { gpu: 'NVIDIA GeForce RTX 5090', class: 'nvidia-rtx-5090' }, workload: 'website', decodeTps: tps, wallS: site * 3, prompts: 3, avgWatts: watts })),
  picks: [{ model: 'qwen3.8-27b', hardwareClass: 'nvidia-rtx-50', recommended: 'qwen3.8-27b/flyx/dspine', fastest: 'qwen3.8-27b/flyx/dspine', reliable: 'qwen3.8-27b/llama/mtp' }],
};
const engines = [
  { id: 'flyx', name: 'flyx', detail: '', state: 'usable', runtime: 'flyx', installed: false, labels: ['fastest'] },
  { id: 'llama', name: 'llama.cpp', detail: '', state: 'usable', runtime: 'llama', installed: true, inUse: true, version: 'b12532', labels: ['stable'] },
  { id: 'mlx', name: 'MLX', detail: '', state: 'usable', runtime: 'mlx', installed: true },
];
const engineSaves: unknown[] = [];
let models = [...initial];
let saved = { providers: [], onboarded: true, favoriteModels: ['cloud::other'], defaultProviderId: 'cloud', defaultModelId: 'other', voice: { enabled: true, engine: 'apple' } } as AppSettings;
const deleted: string[] = [];
const confirmations: (string | undefined)[] = [];
const loaded: string[] = [];
const autoload = new Set<string>();
const bridge = {
  engineStatus: async () => ({ install: { binPath: '/fixture/llama-server', available: [] }, running: true, resident: [], loading: [], log: [], settings: { port: 11500, autoStart: true, autoload: [...autoload], bind: 'local' }, memory: { kind: 'unified', budgetBytes: 48 * 1024 ** 3 }, engines }),
  engineRunOptions: async (key: string) => (key === 'qwen3.8-27b' ? ways : []),
  benchResults: async () => ({ source: 'cached', fetchedAt: 0, hardwareClass: 'nvidia-rtx-5090', feed }),
  engineInstallPreview: async (runtime: string) => (runtime === 'flyx' ? { runtime, version: 'v0.2.3', sizeBytes: 57 * 1024 ** 2, files: [], build: {} } : null),
  engineSettingsSave: async (patch: { chatEngine?: string }) => { engineSaves.push(patch); return {}; },
  engineModels: async () => [...models], engineDownloads: async () => [], engineCatalog: async () => [],
  runtimeLoad: async (providerId: string, id: string) => { loaded.push(`${providerId}::${id}`); return { ok: true }; },
  engineSetAutoload: async (id: string, on: boolean) => { if (on) autoload.add(id); else autoload.delete(id); return { ok: true }; },
  engineDeleteModel: async (id: string, confirmedPath?: string) => { confirmations.push(confirmedPath); deleted.push(id); models = models.filter(m => m.id !== id); return { ok: true, message: 'Deleted from disk.' }; },
  voiceStatus: async () => ({ engine: 'apple', supported: false, apple: { supported: true, installed: true, installing: false, locale: 'en-US' }, whisper: { installed: false, installing: false, progress: 0 } }),
  decisionsCatalog: async () => [], decisionsModels: async () => [], listProviders: async () => [],
  machineRecommendations: async () => null, acpApps: async () => [],
  getSettings: async () => ({ ...saved }), updateSettings: async (patch: Partial<AppSettings>) => (saved = { ...saved, ...patch }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return Reflect.get(t, k); if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
const root = createRoot(document.getElementById('root')!);
const mount = (empty = false, again = '') => { if (empty) models = []; useStore.setState({ settings: { ...saved }, view: 'models', activeModelId: 'cloud-fixture' }); root.render(<><ModelsWorkspace key={`${empty}${again}`}/><Toasts/></>); };
Object.assign(window, { fixture: { mount, engineSaves, deleted, confirmations, loaded, skipDeletePrompt: () => { useStore.setState({ settings: { ...saved, skipDeleteConfirmation: true } }); }, autoload: () => [...autoload], saved: () => saved, theme: (theme: 'dark' | 'light') => { useStore.setState(state => ({ settings: { ...state.settings!, theme, themePreset: theme === 'dark' ? 'x-plum-dark' : 'x-plum-white' } })); useStore.getState().applyTheme(); } } });
mount();
