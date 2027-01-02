// The model picker with a long library here, a second computer and two cloud providers. Synthetic data only.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { LocalModel, ModelInfo, PlacementRequest, ProviderConfig } from '@nekko-agent/shared';
import '../../src/renderer/styles.css';

const GB = 1024 ** 3;
const calls: unknown[][] = [];
const note = (...c: unknown[]) => { calls.push(c); };

const names = ['Qwen3 8B', 'Qwen3 30B A3B', 'Gemma 3 12B', 'Gemma 3 27B', 'Llama 3.3 70B', 'Mistral Small 24B', 'Phi 4 14B', 'DeepSeek R1 14B', 'Devstral 24B', 'GPT-OSS 20B', 'GLM 4.5 Air', 'Granite 3.3 8B', 'Codestral 22B', 'Qwen3.8 27B'];
const sizes = [5, 18.6, 7.3, 16.5, 42, 14.3, 9.1, 9, 14.3, 12.1, 73, 4.9, 13.3, 16.8];
const local: (LocalModel & { loaded: boolean })[] = names.map((name, i) => ({
  id: name.toLowerCase().replace(/ /g, '-'), name, path: `/Users/sample/.nekko/models/${name.replace(/ /g, '-')}-GGUF/${name.replace(/ /g, '-')}-Q4_K_M.gguf`,
  sizeBytes: sizes[i]! * GB, quantization: 'Q4_K_M', parameterSize: name.match(/\d+B/)?.[0], modality: 'chat', layers: name === 'Qwen3.8 27B' ? 64 : 48, maxContext: 131072, architecture: name === 'Qwen3.8 27B' ? 'qwen35' : 'llama',
  addedAt: 1, managed: true, loaded: false,
}));
local.push({ id: 'qwen3.8-dflash2', name: 'Qwen3.8 27B-DFlash2', path: '/Users/sample/.nekko/models/Qwen3.8-27B-DFlash2.gguf', sizeBytes: 1.6 * GB, quantization: 'Q8_0', modality: 'draft', architecture: 'dflash', addedAt: 1, managed: true, loaded: false });

interface Held { bytes: number; context: number; params?: unknown }
const held: Record<'here' | 'studio', Map<string, Held>> = { here: new Map(), studio: new Map([['qwen3.6-35b-a3b', { bytes: 26 * GB, context: 65536 }]]) };
const loading: { id: string; progress: number }[] = [];
const query = new URLSearchParams(location.search);
const unified = query.get('pools') !== 'split';
let installing = 0;

const away: ModelInfo[] = ['Qwen3.6 35B A3B', 'Qwen3.8 27B', 'Gemma 3 27B'].map((name, i) => ({ id: name.toLowerCase().replace(/ /g, '-'), name, providerId: 'computer:studio', sizeBytes: [21.2, 16.8, 16.5][i]! * GB, contextLength: 262144, details: { path: `D:\\models\\${name}.gguf`, quantization: 'Q4_K_M', parameterSize: name.match(/\d+B/)![0] } }));
const cloud: Record<string, ModelInfo[]> = {
  claude: [['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-haiku-5-5', 'Claude Haiku 5.5']].map(([id, name]) => ({ id: id!, name: name!, providerId: 'claude', contextLength: 1_000_000 })),
  openai: [{ id: 'gpt-5.5', name: 'GPT-5.5', providerId: 'openai', contextLength: 400_000, inputPricePerM: 5, outputPricePerM: 30 }],
};
cloud.work = cloud.claude!.map((m) => ({ ...m, providerId: 'work' }));

const providers: ProviderConfig[] = [
  { id: 'claude', kind: 'anthropic', label: 'Claude Personal', enabled: true, baseUrl: '', auth: 'subscription', tokenKey: 'claude:a' },
  { id: 'work', kind: 'anthropic', label: 'Claude Acme', enabled: true, baseUrl: '', auth: 'subscription', tokenKey: 'claude:b' },
  { id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, baseUrl: '' },
  { id: 'nekko-engine', kind: 'llamacpp', label: 'Nekko Agent engine', enabled: true, baseUrl: '' },
  { id: 'computer:studio', kind: 'openai-compat', label: 'Studio Model Server', enabled: true, baseUrl: '', computerId: 'studio' },
];

const total = 64;
const used = () => [...held.here.values()].reduce((n, h) => n + h.bytes, 0) / GB;
const place = (id: string, r: PlacementRequest) => {
  const m = local.find((x) => x.id === id)!;
  const weights = m.sizeBytes; const kv = r.contextTokens * r.sessions * 70_000; const overhead = 0.6 * GB;
  const need = weights + kv + overhead; const other = 14 * GB + used() * GB - (held.here.get(id)?.bytes ?? 0);
  const room = (unified ? total : 24) * GB - other;
  const share = { weightsBytes: weights, kvCacheBytes: kv, overheadBytes: overhead, pinnedBytes: 0 }; const none = { weightsBytes: 0, kvCacheBytes: 0, overheadBytes: 0, pinnedBytes: 0 };
  return { verdict: need > room ? 'wont-load' : need > room * 0.85 ? 'tight' : 'fits', ...(need > room ? { reason: 'vram', shortByBytes: need - room } : {}), unified, deviceName: 'Sample GPU',
    vram: { totalBytes: (unified ? total : 24) * GB, otherBytes: other, availBytes: room, model: share }, ram: { totalBytes: total * GB, otherBytes: 20 * GB, availBytes: 40 * GB, model: none }, disk: { tableBytes: 0, overflowBytes: 0 }, spareVramBytes: 0 };
};
const request = (contextTokens: number) => ({ runOn: 'gpu', contextTokens, sessions: 1, kvCacheDtype: 'q8_0', gpuLayers: 48, cpuMoeLayers: 0, cpuFfnLayers: 0, kvOnGpu: true, mmap: true, pin: false, tablesOnDisk: true, moeCacheBytes: 0 });
const listHere = () => local.filter((m) => m.modality === 'chat').map((m): ModelInfo => ({ id: m.id, name: m.name, providerId: 'nekko-engine', sizeBytes: m.sizeBytes, loaded: held.here.has(m.id), details: { path: m.path, quantization: m.quantization! } }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const engine = (id: string, name: string, over = {}) => ({ id, name, detail: '', state: 'usable', runtime: id, installed: false, ...over });

const api: Record<string, unknown> = {
  listModels: async (pid: string) => (pid === 'nekko-engine' ? listHere() : pid === 'computer:studio' ? away : cloud[pid] ?? []),
  engineModels: async () => local.map((m) => ({ ...m, loaded: held.here.has(m.id) })),
  engineStatus: async () => ({ running: true, resident: [...held.here].map(([id, h]) => ({ id, vramBytes: h.bytes, contextLength: h.context, params: h.params })), loading: loading.map((l) => ({ ...l, phase: 'loading', startedAt: 1 })), log: [], port: 1, settings: { autoload: [] }, install: {},
    engines: [engine('llama', 'llama.cpp', { installed: true, inUse: true }), engine('bloomery', 'Bloomery'), engine('mlx', 'MLX', { installed: true })] }),
  getGpuStats: async () => ({ source: 'ioreg', devices: [], unified, totalMB: (unified ? total : 24) * 1024, usedMB: (2 + used()) * 1024, freeMB: 1 }),
  getSystemStats: async () => ({ cpuPct: 1, cpuCores: 10, memUsedMB: (22 + (unified ? used() : 0)) * 1024, memTotalMB: total * 1024 }),
  computerEngineStatus: async () => ({ running: true, resident: [...held.studio].map(([id, h]) => ({ id, vramBytes: h.bytes, contextLength: h.context })), loading: [], settings: { clientModelSettings: query.get('locked') === null } }),
  computerStats: async () => ({ gpu: { source: 'nvidia-smi', devices: [], totalMB: 32 * 1024, usedMB: 27.2 * 1024, freeMB: 1 }, system: { cpuPct: 1, cpuCores: 24, memUsedMB: 22.4 * 1024, memTotalMB: 128 * 1024 } }),
  computerModelServer: async (id: string, channel: string, args: string[]) => { note(channel, id, ...args); await wait(200); if (channel === 'model:unload') held.studio.delete(args[1]!); else held.studio.set(args[1]!, { bytes: 20 * GB, context: 32768 }); return { ok: true }; },
  runtimeLoad: async (_p: string, id: string, params: { contextTokens?: number }) => {
    note('load', id, params);
    const row = { id, progress: 0.1 }; loading.push(row);
    for (const p of [0.4, 0.8]) { await wait(150); row.progress = p; }
    loading.splice(loading.indexOf(row), 1);
    held.here.set(id, { bytes: local.find((m) => m.id === id)!.sizeBytes + 2 * GB, context: params.contextTokens ?? 32768, params });
    return { ok: true };
  },
  unloadModel: async (_p: string, id: string) => { note('unload', id); await wait(150); held.here.delete(id); return { ok: true }; },
  runtimePlace: async (_p: string, id: string, r: PlacementRequest) => place(id, r),
  runtimeRecommend: async (_p: string, id: string) => ({ request: request(32768), plan: place(id, request(32768) as never), why: [{ field: 'Context', value: '32k', sentence: 'Room for a long chat with memory to spare.' }] }),
  runtimeAutoFit: async () => null,
  machineSpeedEstimates: async (q: { builds: { file: string; sizeBytes: number }[] }) => ({ estimates: Object.fromEntries(q.builds.map((b) => [b.file, { tokensPerSecond: 340 / (b.sizeBytes / GB) }])) }),
  engineSaveModelPreset: async (id: string, preset: LocalModel['preset']) => { note('preset', id, preset); const m = local.find((x) => x.id === id)!; m.preset = preset; },
  engineDeleteModel: async (id: string) => { note('delete', id); local.splice(local.findIndex((m) => m.id === id), 1); held.here.delete(id); return { ok: true, message: 'Deleted.' }; },
  engineDownloads: async () => (installing ? [{ id: 'engine:bloomery:b1', kind: 'engine', label: 'Bloomery', target: 'b1', state: 'downloading', receivedBytes: installing * 0.1 * GB, totalBytes: GB, bytesPerSecond: 12e6, startedAt: Date.now() }] : []),
  engineInstallPreview: async () => ({ runtime: 'bloomery', version: 'b1', build: { id: 'b1' }, sizeBytes: GB, files: [{ name: 'bloomery', sizeBytes: GB }] }),
  engineInstall: async () => { note('install'); installing = 4; return { ok: true, message: 'Started' }; },
  updateSettings: async (patch: object) => { note('settings', patch); const { useStore } = await import('../../src/renderer/store'); const settings = { ...useStore.getState().settings, ...patch } as never; useStore.setState({ settings }); return settings; },
  getLimits: async () => null,
};
(window as unknown as { nekko: unknown }).nekko = new Proxy(api, { get: (o, k: string) => o[k] ?? (k.startsWith('on') ? () => () => {} : async () => null) });

async function main() {
  const { useStore } = await import('../../src/renderer/store');
  const { ModelPicker } = await import('../../src/renderer/components/agent-console/ModelPicker');
  const { FusionColumn } = await import('../../src/renderer/components/agent-console/FusionColumn');
  useStore.setState({ settings: { favoriteModels: ['claude::claude-sonnet-5-5'], defaultProviderId: 'claude', defaultModelId: 'claude-opus-5-5' } as never, refreshSettings: async () => {}, providers,
    computers: [{ id: 'studio', name: 'Studio', state: 'online', read: true, change: true, owner: true, route: null }] as never });
  function App() {
    const [open, setOpen] = useState(true);
    const [[pid, mid], choose] = useState<[string, string]>(['claude', 'claude-opus-5-5']);
    const [auto, setAuto] = useState(false);
    const [privacy, setPrivacy] = useState<'offline' | 'incognito' | null>(null);
    const unavailable = privacy === 'offline' ? 'Offline chats stay on this computer' : privacy === 'incognito' ? 'Incognito chats stay on one model' : undefined;
    Object.assign((window as unknown as { integration: object }).integration, { chosen: () => [pid, mid, auto], setPrivacy });
    return <div className="flex h-screen items-end bg-paper p-6">
      <ModelPicker providers={providers} providerId={pid} modelId={auto ? '__auto__' : mid} models={[]} open={open} onOpenChange={setOpen} recent={['openai::gpt-5.5']} onProvider={() => {}} onModel={(p, m) => { setAuto(false); choose([p, m]); }}
        fusionActive={auto} onAutomatic={setAuto} automaticUnavailable={unavailable} fusion={(catalog, pending) => <FusionColumn mode={auto ? 'all' : 'off'} homeLabel="Claude" unavailable={unavailable} loading={pending} onToggle={setAuto} onAllowAll={() => {}} fusion={undefined} onFusion={() => {}} subagents="cloud" onSubagents={() => {}} showSubagents catalog={catalog} onOpenModels={() => {}} />} />
    </div>;
  }
  (window as unknown as { integration: object }).integration = { calls };
  createRoot(document.getElementById('root')!).render(<App />);
}
void main();
