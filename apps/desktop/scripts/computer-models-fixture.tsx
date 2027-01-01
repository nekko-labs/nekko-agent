import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppSettings, ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { useStore } from '../src/renderer/store';
import { ModelsWorkspace } from '../src/renderer/views/ModelsWorkspace';
import { ModelPicker } from '../src/renderer/components/agent-console/ModelPicker';
import { Toasts } from '../src/renderer/components/Toasts';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

// Synthetic only: this computer, a Mac Studio on the same account and a laptop paired by code. No host or network.
Object.assign(window, { nekkoChrome: { platform: 'darwin', titleBarHeight: 38, setTitleBarOverlay: () => {} } });
const GB = 1024 ** 3;
let models = [
  { id: 'qwen3-30b', name: 'Qwen3-30B-A3B-Q4_K_M', path: '/Users/alex/models/Qwen3-30B-A3B-Q4_K_M.gguf', sourceRepo: 'Qwen/Qwen3-30B-GGUF', modality: 'chat', sizeBytes: 18.6 * GB, managed: true, loaded: true, addedAt: 3 },
  { id: 'gemma-4', name: 'Gemma-4-E4B-Q4_K_M', path: '/Users/alex/models/Gemma-4-E4B-Q4_K_M.gguf', modality: 'vision', hasProjector: true, sizeBytes: 5 * GB, managed: true, loaded: false, addedAt: 2 },
  { id: 'codestral', name: 'Codestral-22B-Q4_K_M', path: '/Users/alex/.lmstudio/models/Codestral-22B-Q4_K_M.gguf', modality: 'chat', sizeBytes: 13.3 * GB, managed: false, folderProvider: 'lmstudio', loaded: false, addedAt: 1 },
];
let jobs: object[] = [{ id: 'j1', kind: 'model', label: 'Llama 4 Scout · Q4_K_M', target: 'llama4', file: 'Llama-4-Scout-Q4_K_M.gguf', state: 'downloading', receivedBytes: 21 * GB, totalBytes: 65 * GB, bytesPerSecond: 92e6, startedAt: 1 }];
let theirs: Record<string, unknown> = { favoriteModels: ['nekko-engine::qwen3-30b'], defaultProviderId: 'nekko-engine', defaultModelId: 'qwen3-30b' };
const calls: unknown[][] = [];
const found = { id: 'Qwen/Qwen3-8B-GGUF', name: 'Qwen3 8B', owner: 'Qwen', tags: [], downloads: 412_000, quants: [] };
const computerModels = async (id: string, channel: string, args: unknown[] = []) => {
  calls.push([id, channel, args]);
  if (channel === 'engine:models') return models;
  if (channel === 'engine:downloads') return jobs;
  if (channel === 'engine:catalog') return [found];
  if (channel === 'engine:catalogDetail') return { ...found, quants: [{ label: 'Q4_K_M', file: 'Qwen3-8B-Q4_K_M.gguf', sizeBytes: 5 * GB }, { label: 'Q8_0', file: 'Qwen3-8B-Q8_0.gguf', sizeBytes: 8.7 * GB }] };
  if (channel === 'engine:downloadModel') { jobs = [{ id: 'j2', kind: 'model', label: 'Qwen3 8B · Q4_K_M', target: 'q8', file: 'Qwen3-8B-Q4_K_M.gguf', state: 'queued', receivedBytes: 0, startedAt: 2 }, ...jobs]; return { ok: true, message: 'Started.' }; }
  if (channel === 'engine:cancelDownload') { jobs = jobs.filter((j) => (j as { id: string }).id !== args[0]); return null; }
  if (channel === 'engine:deleteModel') { models = models.filter((m) => m.id !== args[0]); return { ok: true, message: 'Deleted from disk.' }; }
  if (channel === 'settings:update') theirs = { ...theirs, ...(args[0] as object) };
  return theirs;
};
const PID = '@studio:nekko-engine';
const list = (): ModelInfo[] => models.map((m) => ({ id: m.id, name: m.name, providerId: PID, loaded: m.loaded, details: { path: m.path } }));
const providers = [{ id: PID, kind: 'llamacpp', label: 'Nekko Agent engine', enabled: true, baseUrl: '' }] as ProviderConfig[];
let saved = { providers: [], onboarded: true, favoriteModels: [], machineName: 'laptop' } as unknown as AppSettings;
const bridge = {
  computerModels, computerRead: async () => models.map((m) => ({ id: m.id, name: m.name })), computerModelServer: async () => null,
  computerEngineStatus: async () => ({ running: true, installed: true, resident: [{ id: 'qwen3-30b' }], settings: { maxLoaded: 2, idleTtlSeconds: 900, jitLoad: true, clientModelSettings: true } }),
  listModels: async () => list(), listProviders: async () => [], engineModels: async () => [{ ...models[1], id: 'here', name: 'Local model' }], engineDownloads: async () => [], engineCatalog: async () => [],
  engineStatus: async () => ({ install: { binPath: '/fixture/llama-server', available: [] }, running: true, resident: [], loading: [], log: [], settings: { port: 11500, autoStart: true, autoload: [], bind: 'local' }, memory: { kind: 'unified', budgetBytes: 48 * GB }, engines: [] }),
  voiceStatus: async () => ({ engine: 'apple', supported: false, apple: { supported: true, installed: true, installing: false, locale: 'en-US' }, whisper: { installed: false, installing: false, progress: 0 } }),
  decisionsCatalog: async () => [], decisionsModels: async () => [], acpApps: async () => [], engineRunOptions: async () => [],
  getSettings: async () => ({ ...saved }), updateSettings: async (patch: Partial<AppSettings>) => (saved = { ...saved, ...patch }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return Reflect.get(t, k); if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

function Picker() {
  const [open, setOpen] = useState(true);
  const [modelId, setModel] = useState('qwen3-30b');
  return <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 16, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
    <div><ModelPicker open={open} onOpenChange={setOpen} providers={providers} providerId={PID} modelId={modelId} models={list()} onProvider={() => {}} onModel={(_p, m) => setModel(m)} /></div>
  </main>;
}
const pc = (o: object) => ({ relayUrl: '', alts: [], pairedAt: 1, color: 0, state: 'online', route: null, read: true, change: true, ...o });
const root = createRoot(document.getElementById('root')!);
const mount = (what: 'page' | 'picker', modelsComputer: string | null = 'studio') => {
  useStore.setState({ settings: { ...saved }, view: 'modelserver', computers: [pc({ id: 'studio', name: 'Mac Studio', owner: true }), pc({ id: 'office', name: 'Office PC', owner: false })], modelsComputer } as never);
  root.render(<>{what === 'page' ? <ModelsWorkspace /> : <Picker />}<Toasts /></>);
};
Object.assign(window, { fixture: { mount, calls, theirs: () => theirs, saved: () => saved, theme: (theme: 'dark' | 'light') => { useStore.setState((s) => ({ settings: { ...s.settings!, theme, themePreset: theme === 'dark' ? 'x-plum-dark' : 'x-plum-white' } })); useStore.getState().applyTheme(); } } });
mount('page');
