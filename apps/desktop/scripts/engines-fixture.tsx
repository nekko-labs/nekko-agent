// The Models page with a synthetic model server, for the Engines block:
// `fixture.machine(name)` swaps the computer the engine list is for. No host,
// no network, no real downloads.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { ModelsWorkspace } from '../src/renderer/views/ModelsWorkspace';
import type { AppSettings, LocalModel } from '@nekko-agent/shared';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

Object.assign(window, { nekkoChrome: { platform: 'darwin', titleBarHeight: 38, setTitleBarOverlay: () => {} } });

type Row = { id: string; name: string; detail: string; state: 'usable' | 'unsupported' | 'planned'; reason?: string; labels?: string[]; runtime?: string; installed?: boolean; version?: string; source?: string; inUse?: boolean };
const DETAIL: Record<string, [string, string]> = {
  llama: ['llama.cpp', 'Runs any GGUF model, on every computer.'],
  mlx: ['MLX', "Apple's own framework. Runs MLX models."],
  omlx: ['oMLX', 'MLX with batching and a prompt cache kept on disk.'],
  basalt: ['Basalt', 'Built for RTX 50 series cards. Runs its own model packs.'],
  airllm: ['AirLLM', 'Reads a model too big for this computer one layer at a time. Slow, for background work.'],
  flyx: ['flyx', 'An NVIDIA inference engine for GGUF models. Runs on RTX 30 series and newer.'],
  bloomery: ['Bloomery', 'Runs mixture-of-experts GGUF models bigger than the card, across graphics memory, RAM and disk. RTX 30 series and newer.'],
  squid5090: ['squid5090', 'Built for one RTX 5090. Runs Inkling 2 Mini.'],
};
const on = (id: string, more: Partial<Row> = {}): Row => ({ id, name: DETAIL[id][0], detail: DETAIL[id][1], state: 'usable', runtime: id, ...more });
const off = (id: string, reason: string, state: Row['state'] = 'unsupported'): Row => ({ id, name: DETAIL[id][0], detail: DETAIL[id][1], state, reason });
const NOT_BUILT = 'Not in this version of Nekko yet';
const llama = { installed: true, version: 'b12532', source: 'managed' };
/** Each machine's rows as the daemon lists them (usable engines fastest first); the first installed row is in use until one is chosen. */
const MACHINES: Record<string, Row[]> = {
  mac: [on('llama', { ...llama, labels: ['fastest'] }), on('mlx', { labels: ['stable'], installed: true, version: 'mlx-lm 0.31.3', source: 'managed' }), on('airllm'), off('omlx', NOT_BUILT, 'planned'), off('bloomery', NOT_BUILT, 'planned'), off('basalt', 'NVIDIA RTX 50 series only'), off('flyx', 'NVIDIA RTX 30 series or newer'), off('squid5090', 'NVIDIA RTX 5090 only')],
  'mac-no-mlx': [on('llama', { ...llama, labels: ['fastest'] }), on('mlx', { labels: ['stable'] }), on('airllm'), off('omlx', NOT_BUILT, 'planned'), off('bloomery', NOT_BUILT, 'planned'), off('basalt', 'NVIDIA RTX 50 series only'), off('flyx', 'NVIDIA RTX 30 series or newer'), off('squid5090', 'NVIDIA RTX 5090 only')],
  linux5090: [on('flyx', { labels: ['fastest'] }), on('bloomery'), on('llama', { ...llama, labels: ['stable'] }), on('airllm'), on('basalt'), off('squid5090', NOT_BUILT, 'planned'), off('mlx', 'macOS only'), off('omlx', 'macOS only')],
  windows5090: [on('flyx', { labels: ['fastest'] }), on('bloomery'), on('llama', { ...llama, labels: ['stable'] }), on('airllm'), on('basalt'), off('mlx', 'macOS only'), off('omlx', 'macOS only'), off('squid5090', 'Linux only')],
  // The same machine once flyx is installed: it is the fastest installed engine, so it is in use.
  'windows5090-flyx': [on('flyx', { labels: ['fastest'], installed: true, version: 'flyx 0.2.3', source: 'managed' }), on('bloomery'), on('llama', { ...llama, labels: ['stable'] }), on('airllm'), on('basalt'), off('mlx', 'macOS only'), off('omlx', 'macOS only'), off('squid5090', 'Linux only')],
  // Basalt installed: Use and Uninstall, and a pack in the library to run on it.
  // Bloomery installed and flyx not: the fastest installed engine, so it is in use.
  'windows5090-bloomery': [on('flyx', { labels: ['fastest'] }), on('bloomery', { installed: true, version: 'bloomery 0.4.6', source: 'managed' }), on('llama', { ...llama, labels: ['stable'] }), on('airllm'), on('basalt'), off('mlx', 'macOS only'), off('omlx', 'macOS only'), off('squid5090', 'Linux only')],
  'windows5090-basalt': [on('flyx', { labels: ['fastest'] }), on('bloomery'), on('llama', { ...llama, labels: ['stable'] }), on('airllm'), on('basalt', { installed: true, version: 'basalt 0.6.2', source: 'managed' }), off('mlx', 'macOS only'), off('omlx', 'macOS only'), off('squid5090', 'Linux only')],
  // An RTX 5090 on an old driver: neither NVIDIA engine can run.
  'windows5090-olddriver': [on('llama', llama), on('airllm'), off('basalt', 'Requires NVIDIA driver 580 or newer'), off('flyx', 'Requires NVIDIA driver 580 or newer'), off('bloomery', 'Requires NVIDIA driver 580 or newer'), off('mlx', 'macOS only'), off('omlx', 'macOS only'), off('squid5090', 'Linux only')],
  // An RTX 30 series card on an old driver.
  windows3080: [on('llama', llama), on('airllm'), off('basalt', 'NVIDIA RTX 50 series only'), off('flyx', 'Requires NVIDIA driver 580 or newer'), off('bloomery', 'Requires NVIDIA driver 580 or newer'), off('mlx', 'macOS only'), off('omlx', 'macOS only'), off('squid5090', 'NVIDIA RTX 5090 only')],
  pc: [on('llama', llama), off('mlx', 'macOS only'), off('omlx', 'macOS only'), off('basalt', 'NVIDIA RTX 50 series only'), off('airllm', 'Windows, Linux or Apple Silicon only'), off('flyx', 'NVIDIA RTX 30 series or newer'), off('bloomery', 'NVIDIA RTX 30 series or newer'), off('squid5090', 'NVIDIA RTX 5090 only')],
};
let machine = 'mac';
// What main's daemon says about Basalt (not built, no pack listed), for the "before" captures.
let legacy = false;
let chosen: string | undefined;
const saves: unknown[] = [];
const installs: Array<[string | null, string]> = [];
// The page as it is on main, before flyx: the same machines without that row, and llama.cpp alone has nothing to compare.
let baseline = false;
const engines = () => {
  let rows = MACHINES[machine].map((r) => legacy && r.id === 'basalt' && r.state === 'usable' ? off('basalt', NOT_BUILT, 'planned') : r);
  if (baseline) rows = rows.filter((r) => r.id !== 'flyx').map((r) => (r.id === 'llama' && /^(linux|windows)/.test(machine) ? { ...r, labels: undefined } : r));
  const picked = rows.find((r) => r.id === chosen && r.installed) ?? rows.find((r) => r.installed);
  return rows.map((r) => ({ ...r, inUse: r === picked || undefined }));
};
const build = { id: 'macos-arm64-metal', platform: 'darwin', arch: 'arm64', backend: 'metal', assetPattern: 'x', requires: 'An Apple Silicon Mac.' };

const local = (id: string, data: Partial<LocalModel>): LocalModel & { loaded: boolean } => ({ id, path: `/fixture/${id}`, name: id, loaded: false, sizeBytes: 0, addedAt: 0, managed: true, ...data });
const models = [
  local('gemma', { name: 'Gemma-4-E4B-Q4_K_M', parameterSize: '7.5B', quantization: 'Q4_K_M', modality: 'vision', hasProjector: true, sizeBytes: 5 * 1024 ** 3, addedAt: 500, maxContext: 262144 }),
  local('qwen', { name: 'Qwen3.5-9B-Q4_K_M', modality: 'chat', sizeBytes: 6.1 * 1024 ** 3, addedAt: 400 }),
];
// A Basalt pack as the library lists it: one file, not a GGUF, so its header was never read.
const pack = local('qwen-basalt', { name: 'Qwen3.8-27B-QUASAR-NVFP4.basalt', format: 'basalt', readable: false, modality: 'chat', sizeBytes: 21_149_505_930, addedAt: 600 });
let saved = { providers: [], onboarded: true, favoriteModels: [], voice: { enabled: true, engine: 'apple' } } as unknown as AppSettings;
const bridge = {
  engineStatus: async () => ({
    install: { binPath: '/fixture/llama-server', version: 'b12532', source: 'managed', available: [] },
    diffusionInstall: { binPath: '/fixture/sd-server', version: 'master-1086', source: 'managed', available: [build] },
    mlxInstall: { available: machine.startsWith('mac') ? [build] : [] },
    engines: engines(),
    running: true, resident: [], loading: [], log: [], port: 11500,
    settings: { port: 11500, autoStart: true, bind: 'local', jitLoad: true, idleTtlSeconds: 900, maxLoaded: 2, chatEngine: chosen },
    memory: { kind: 'unified', budgetBytes: 48 * 1024 ** 3 },
  }),
  engineSettingsSave: async (patch: { chatEngine?: string }) => { saves.push(patch); if (patch.chatEngine) chosen = patch.chatEngine; return {}; },
  // What the daemon's install preview said on an RTX 5090 under Windows (2026-12-04): flyx is one
  // 60 MB binary; AirLLM is uv plus Python, PyTorch and airllm. Sizes come from here, never from the row.
  // Bloomery's, as the daemon gave it on that machine (2026-12-12): the sm120a build, its
  // unpacked size for the disk and the archive's download size.
  engineInstallPreview: async (runtime: string) => runtime === 'bloomery'
    ? { runtime, version: 'bloomery 0.4.6', build: { id: 'windows-x86_64-cuda-sm120a' }, sizeBytes: 98_752_128, files: [{ name: 'bloomery-0.4.6-windows-x86_64-cuda-sm120a.zip', sizeBytes: 35_519_544 }] }
    : runtime === 'flyx'
    ? { runtime, version: 'flyx 0.2.3', sizeBytes: 59_979_776, files: [{ name: 'flyx-0.2.3-windows-x86_64-cuda13.exe', sizeBytes: 59_979_776 }] }
    // Basalt's preview is its archive plus the pinned CUDA 13 runtime, as the daemon sums them.
    : runtime === 'basalt' ? { runtime, version: 'basalt 0.6.2', sizeBytes: 94_944_908 + 426_314_199, files: [{ name: 'basalt 0.6.2', sizeBytes: 94_944_908 }, { name: 'CUDA 13 runtime', sizeBytes: 426_314_199 }] }
    : runtime === 'airllm' ? { runtime, version: 'airllm 4.0.1 (uv 0.12.21)', sizeBytes: 2_726_297_600, files: [{ name: 'uv-x86_64-pc-windows-msvc.zip', sizeBytes: 17_825_792 }, { name: 'Python, PyTorch and airllm 4.0.1', sizeBytes: 2_708_471_808 }] }
    : { runtime, version: 'mlx-lm 0.31.3 (uv 0.12.21)', build, sizeBytes: 420 * 1024 ** 2, files: [{ name: 'uv-aarch64-apple-darwin.tar.gz', sizeBytes: 17 * 1024 ** 2 }, { name: 'Python and mlx-lm 0.31.3', sizeBytes: 403 * 1024 ** 2 }] },
  engineInstall: async (buildId: string | undefined, runtime: string) => { installs.push([buildId ?? null, runtime]); return { ok: true, message: 'Installing.' }; },
  engineModels: async () => machine.includes('5090') && !legacy ? [...models, pack] : [...models], engineDownloads: async () => [], engineCatalog: async () => [],
  voiceStatus: async () => ({ engine: 'apple', supported: false, apple: { supported: true, installed: true, installing: false, locale: 'en-US' }, whisper: { installed: false, installing: false, progress: 0 } }),
  decisionsCatalog: async () => [], decisionsModels: async () => [], listProviders: async () => [],
  machineRecommendations: async () => null, engineRunOptions: async () => [],
  getSettings: async () => ({ ...saved }), updateSettings: async (patch: Partial<AppSettings>) => (saved = { ...saved, ...patch }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return Reflect.get(t, k); if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
const root = createRoot(document.getElementById('root')!);
let mounts = 0;
const mount = () => { useStore.setState((state) => ({ settings: { ...saved, theme: state.settings?.theme, themePreset: state.settings?.themePreset }, view: 'models', activeModelId: 'cloud-fixture' })); root.render(<ModelsWorkspace key={`${machine}-${mounts++}`} />); };
Object.assign(window, { fixture: {
  machine: (name: string) => { machine = name; chosen = undefined; mount(); },
  saves: () => saves,
  installs: () => installs,
  baseline: (on: boolean) => { baseline = on; },
  legacy: (on: boolean) => { legacy = on; },
  // A fresh page in the current theme: a hidden window does not finish a theme's colour transitions.
  remount: () => mount(),
  theme: (theme: 'dark' | 'light') => { useStore.setState(state => ({ settings: { ...state.settings!, theme, themePreset: theme === 'dark' ? 'x-plum-dark' : 'x-plum-white' } })); useStore.getState().applyTheme(); },
} });
mount();
