// The Models page with a big library: one family with 20 variants on this
// machine, so its section pages at 12 rows with a Show more button (#5238).
// Network-free: every bridge call is local.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { ModelsWorkspace } from '../src/renderer/views/ModelsWorkspace';
import { Toasts } from '../src/renderer/components/Toasts';
import type { AppSettings, GpuFit, LocalModel } from '@nekko-agent/shared';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

Object.assign(window, { nekkoChrome: { platform: 'win32', titleBarHeight: 38, setTitleBarOverlay: () => {} } });

const GB = 1024 ** 3;
const NEKKO = 'C:\\Users\\me\\.nekko\\models';
const local = (id: string, data: Partial<LocalModel> & { gpuFit?: GpuFit }): LocalModel & { loaded: boolean; gpuFit?: GpuFit } => ({ id, path: `${NEKKO}\\${id}.gguf`, name: id, loaded: false, sizeBytes: 0, addedAt: 0, managed: true, ...data });
const models: LocalModel[] = [];
for (let i = 1; i <= 20; i++) {
  models.push(local(`qwen4-35b-q${String(i).padStart(2, '0')}`, {
    name: `Qwen4-35B-A3B-Q${String(i).padStart(2, '0')}`,
    sourceRepo: 'unsloth/Qwen4-35B-A3B-GGUF',
    parameterSize: '35B',
    quantization: `Q${String(i).padStart(2, '0')}`,
    modality: 'chat',
    sizeBytes: (14 + i) * GB,
    addedAt: 1000 - i,
    gpuFit: i % 3 === 0 ? 'partial' : 'full',
  }));
}
const engines = [{ id: 'llama', name: 'llama.cpp', detail: '', state: 'usable', runtime: 'llama', installed: true, inUse: true, version: 'b12811', labels: ['stable'] }];
const saved = { providers: [], onboarded: true, voice: { enabled: false } } as unknown as AppSettings;
const bridge = {
  engineStatus: async () => ({ install: { binPath: 'C:\\fixture\\llama-server.exe', available: [] }, running: true, resident: [], loading: [], log: [], settings: { port: 11500, autoStart: true, autoload: [], bind: 'local' }, memory: { kind: 'vram', budgetBytes: 24 * GB }, engines }),
  engineModels: async () => [...models],
  engineDownloads: async () => [],
  engineCatalog: async () => [],
  engineCatalogModel: async () => null,
  engineCatalogDetail: async () => null,
  engineCatalogChecks: async () => ({}),
  engineFolders: async () => ({ folders: [{ id: 'nekko', path: NEKKO, enabled: true, primary: true, exists: true, modelCount: models.length, sizeBytes: 340 * GB }], suggestions: [] }),
  listModelFolders: async () => [],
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