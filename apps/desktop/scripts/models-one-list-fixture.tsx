// The Models list with a download going, models in two folders, and a search
// that finds a release from this week. Network-free: every bridge call is local.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { ModelsWorkspace } from '../src/renderer/views/ModelsWorkspace';
import { Toasts } from '../src/renderer/components/Toasts';
import type { AppSettings, CatalogModel, CatalogSort, DownloadJob, GpuFit, LocalModel } from '@nekko-agent/shared';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

Object.assign(window, { nekkoChrome: { platform: 'win32', titleBarHeight: 38, setTitleBarOverlay: () => {} } });

const GB = 1024 ** 3;
const NEKKO = 'C:\\Users\\me\\.nekko\\models';
const LMS = 'C:\\Users\\me\\.lmstudio\\models';
const local = (id: string, data: Partial<LocalModel> & { gpuFit?: GpuFit }): LocalModel & { loaded: boolean; gpuFit?: GpuFit } => ({ id, path: `${NEKKO}\\${id}.gguf`, name: id, loaded: false, sizeBytes: 0, addedAt: 0, managed: true, ...data });
const models = [
  local('gemma', { name: 'Gemma-4-E4B-Q4_K_M', parameterSize: '7.5B', quantization: 'Q4_K_M', modality: 'vision', hasProjector: true, sizeBytes: 5 * GB, addedAt: 500, gpuFit: 'full', path: `${NEKKO}\\unsloth\\gemma-4-E4B-GGUF\\Gemma-4-E4B-Q4_K_M.gguf` }),
  local('qwen35', { name: 'Qwen3.5-9B-Q4_K_M', parameterSize: '9B', quantization: 'Q4_K_M', modality: 'chat', sizeBytes: 6.1 * GB, addedAt: 400, gpuFit: 'full', managed: false, folderProvider: 'lmstudio', path: `${LMS}\\lmstudio-community\\Qwen3.5-9B-GGUF\\Qwen3.5-9B-Q4_K_M.gguf` }),
  local('qwen38', { name: 'Qwen3.8-27B-Q4_K_M', parameterSize: '27B', quantization: 'Q4_K_M', modality: 'chat', sizeBytes: 16.8 * GB, addedAt: 300, gpuFit: 'partial', managed: false, folderProvider: 'lmstudio', path: `${LMS}\\lmstudio-community\\Qwen3.8-27B-GGUF\\Qwen3.8-27B-Q4_K_M.gguf` }),
  local('bge', { name: 'BGE Small', parameterSize: '33M', quantization: 'Q8_0', modality: 'embedding', sizeBytes: 36 * 1024 ** 2, addedAt: 100, gpuFit: 'cpu', path: `${NEKKO}\\CompendiumLabs\\bge-small-en-v1.5-gguf\\bge-small-en-v1.5-q8_0.gguf` }),
];
const group = 'model:unsloth/Qwen4-35B-A3B-GGUF:Q4_K_M';
const jobs: DownloadJob[] = [
  { id: group, kind: 'model', label: 'Qwen4 35B A3B · Q4_K_M', groupLabel: 'Qwen4 35B A3B · Q4_K_M', group, target: 'unsloth/Qwen4-35B-A3B-GGUF', file: 'Qwen4-35B-A3B-Q4_K_M.gguf', state: 'downloading', receivedBytes: 8.4 * GB, totalBytes: 21 * GB, bytesPerSecond: 42 * 1024 ** 2, startedAt: 1 },
  { id: `${group}:mmproj-F16.gguf`, kind: 'model', label: 'mmproj-F16.gguf', groupLabel: 'Qwen4 35B A3B · Q4_K_M', group, target: 'unsloth/Qwen4-35B-A3B-GGUF', file: 'mmproj-F16.gguf', state: 'done', receivedBytes: 0.9 * GB, totalBytes: 0.9 * GB, startedAt: 2 },
];
const quant = (label: string, sizeBytes: number, file: string) => ({ label, file, sizeBytes, extraFiles: [] });
const repo = (id: string, extra: Partial<CatalogModel>): CatalogModel => ({ id, name: id.split('/')[1].replace(/-GGUF$/, '').replace(/-/g, ' '), owner: id.split('/')[0], tags: ['chat'], quants: [], ...extra });
const found: CatalogModel[] = [
  repo('unsloth/Qwen4-35B-A3B-GGUF', { parameterSize: '35B', baseModel: 'Qwen/Qwen4-35B-A3B', downloads: 0, likes: 986, quants: [quant('Q3_K_M', 16 * GB, 'Qwen4-35B-A3B-Q3_K_M.gguf'), quant('Q4_K_M', 21 * GB, 'Qwen4-35B-A3B-Q4_K_M.gguf'), quant('Q8_0', 37 * GB, 'Qwen4-35B-A3B-Q8_0.gguf')] }),
  repo('bartowski/Qwen4-35B-A3B-GGUF', { parameterSize: '35B', baseModel: 'Qwen/Qwen4-35B-A3B', downloads: 0, quants: [quant('Q4_K_M', 21 * GB, 'Qwen_Qwen4-35B-A3B-Q4_K_M.gguf')] }),
  repo('unsloth/Qwen3.5-4B-GGUF', { parameterSize: '4B', baseModel: 'Qwen/Qwen3.5-4B', downloads: 1_704_051, quants: [quant('Q4_K_M', 2.7 * GB, 'Qwen3.5-4B-Q4_K_M.gguf'), quant('Q8_0', 4.5 * GB, 'Qwen3.5-4B-Q8_0.gguf')] }),
  repo('lmstudio-community/Qwen3.5-9B-GGUF', { parameterSize: '9B', downloads: 900_000, quants: [quant('Q4_K_M', 6.1 * GB, 'Qwen3.5-9B-Q4_K_M.gguf')] }),
];
// What Hugging Face answers for each order: Newest and Most downloads bring repositories the default does not.
const DAY = 86_400_000;
const bySort: Record<CatalogSort, CatalogModel[]> = {
  best: found,
  newest: [
    repo('mradermacher/Qwen4-35B-A3B-Coder-GGUF', { parameterSize: '35B', downloads: 0, createdAt: Date.now() - 1000, quants: [quant('Q4_K_M', 21 * GB, 'a-Q4_K_M.gguf')] }),
    { ...found[0], createdAt: Date.now() - 3 * DAY },
    { ...found[2], createdAt: Date.now() - 90 * DAY },
  ],
  downloads: [found[2], repo('Qwen/Qwen3-4B-GGUF', { parameterSize: '4B', downloads: 910_000, quants: [quant('Q4_K_M', 2.5 * GB, 'Qwen3-4B-Q4_K_M.gguf')] }), found[0]],
};
const folders = {
  folders: [
    { id: 'nekko', path: NEKKO, enabled: true, primary: true, exists: true, modelCount: 2, sizeBytes: 5.04 * GB },
    { id: 'lmstudio', provider: 'lmstudio', path: LMS, enabled: true, exists: true, modelCount: 2, sizeBytes: 22.9 * GB },
    { id: 'dir-old', path: 'D:\\old-models', enabled: false, custom: true, exists: true, modelCount: 0, sizeBytes: 0 },
  ],
  suggestions: [{ provider: 'ollama', path: 'C:\\Users\\me\\.ollama\\models', modelCount: 3, sizeBytes: 14 * GB }],
};
const engines = [{ id: 'llama', name: 'llama.cpp', detail: '', state: 'usable', runtime: 'llama', installed: true, inUse: true, version: 'b12811', labels: ['stable'] }];
const saved = { providers: [], onboarded: true, voice: { enabled: false } } as unknown as AppSettings;
const bridge = {
  engineStatus: async () => ({ install: { binPath: 'C:\\fixture\\llama-server.exe', available: [] }, running: true, resident: [], loading: [], log: [], settings: { port: 11500, autoStart: true, autoload: [], bind: 'local' }, memory: { kind: 'vram', budgetBytes: 24 * GB }, engines }),
  engineModels: async () => [...models],
  engineDownloads: async () => [...jobs],
  engineCatalog: async (query?: string, _format?: string, sort: CatalogSort = 'best') => (!query ? [] : /qwen/i.test(query) ? bySort[sort] : []),
  engineCatalogModel: async (id: string) => found.find(m => m.id === id) ?? null,
  engineCatalogDetail: async (id: string) => found.find(m => m.id === id) ?? null,
  engineCatalogChecks: async () => ({}),
  engineFolders: async () => folders, listModelFolders: async () => [],
  engineRunOptions: async () => [], benchResults: async () => null,
  voiceStatus: async () => ({ engine: 'apple', supported: false, apple: { supported: false, installed: false, installing: false, locale: 'en-US' }, whisper: { installed: false, installing: false, progress: 0 } }),
  decisionsCatalog: async () => [], decisionsModels: async () => [], listProviders: async () => [],
  machineRecommendations: async () => null, acpApps: async () => [],
  getSettings: async () => ({ ...saved }), updateSettings: async (patch: Partial<AppSettings>) => ({ ...saved, ...patch }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return Reflect.get(t, k); if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
const root = createRoot(document.getElementById('root')!);
useStore.setState({ settings: { ...saved }, view: 'models', activeModelId: 'cloud-fixture' });
root.render(<><ModelsWorkspace /><Toasts /></>);
Object.assign(window, { fixture: { theme: (theme: 'dark' | 'light') => { useStore.setState(state => ({ settings: { ...state.settings!, theme, themePreset: theme === 'dark' ? 'x-plum-dark' : 'x-plum-white' } })); useStore.getState().applyTheme(); } } });
