import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppSettings, ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { AUTO_MODEL_ID, subagentModelChoice } from '@nekko-agent/shared';
import { DelegationRouteSettings } from '../src/renderer/components/DelegationRouteSettings';
import { ModelPicker } from '../src/renderer/components/agent-console/ModelPicker';
import { FusionColumn } from '../src/renderer/components/agent-console/FusionColumn';
import { subagentModelPatch } from '../src/renderer/components/SubagentModelControl';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

// Production components; isolated in-memory bridge. No host, credentials, model or external calls.
// ?mode=off|provider|all starts the chat there; ?local=strong|weak|none picks what LM Studio serves.
const query = new URLSearchParams(location.search);
const providers: ProviderConfig[] = [
  { id: 'cloud', kind: 'chatgpt', label: 'ChatGPT · Personal', baseUrl: 'https://chatgpt.com', enabled: true },
  { id: 'local', kind: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', enabled: true },
];
const localModels: Record<string, ModelInfo[]> = {
  strong: [{ id: 'qwen-8b', name: 'Qwen 8B', providerId: 'local', loaded: true }, { id: 'qwen-32b', name: 'Qwen 32B', providerId: 'local' }, { id: 'custom-coder', name: 'Local coding model', providerId: 'local' }],
  weak: [{ id: 'qwen-8b', name: 'Qwen 8B', providerId: 'local', loaded: true }],
  none: [],
};
const local = query.get('local') ?? 'strong';
const shownProviders = local === 'none' ? providers.slice(0, 1) : providers;
const catalogs: Record<string, ModelInfo[]> = {
  // More than eight models in all, so the picker shows its search field.
  cloud: ['gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-4.1', 'gpt-4.1-mini', 'o3', ...(query.get('many') ? Array.from({ length: 14 }, (_, n) => `gpt-5.${n + 1}`) : [])].map((id) => ({ id, providerId: 'cloud', name: id })),
  local: localModels[local] ?? [],
};
let current = { providers: shownProviders, favoriteModels: [], workspaces: [], orchestration: { strategy: 'balanced', maxDepth: 2, maxParallel: 2, subagentModel: 'auto' } } as AppSettings;
const saved: Partial<AppSettings>[] = [];
Object.assign(window, { nekko: {
  listModels: async (id: string) => catalogs[id] ?? [], getLimits: async () => null,
  getLimitsProblem: async () => null, onLimitsUpdated: () => () => {},
  oauthStatus: async () => null, onOAuthStatus: () => () => {},
  updateSettings: async (patch: Partial<AppSettings>) => {
    saved.push(patch); current = { ...current, ...patch }; useStore.setState({ settings: current }); return current;
  },
} });
useStore.setState({ providers: shownProviders, settings: current, refreshProviders: async () => {}, refreshSettings: async () => {}, setView: () => {} } as never);

function Fixture() {
  const settings = useStore((s) => s.settings)!;
  const [open, setOpen] = useState(true);
  const [mode, setMode] = useState<'off' | 'provider' | 'all'>((query.get('mode') as 'off' | 'provider' | 'all') ?? 'off');
  const [model, setModel] = useState(mode === 'off' ? 'gpt-5' : AUTO_MODEL_ID);
  const surface = query.get('surface') ?? 'picker';
  const update = async (patch: Partial<AppSettings>) => { await window.nekko.updateSettings(patch); };
  Object.assign(window, { integration: { saved, reopen: () => setOpen(true), state: () => ({ settings: current, model, mode }) } });
  if (surface === 'settings') return <main className="min-h-screen bg-paper p-4 text-ink"><div className="mx-auto max-w-lg"><h2 className="mb-6 text-lg font-medium">Agents</h2><DelegationRouteSettings settings={settings} update={update} /></div></main>;
  const choice = subagentModelChoice(settings.orchestration);
  // The same wiring as ChatPane: Use Fusion turns on every provider, the switch goes back to one model.
  const toggle = (on: boolean) => { setMode(on ? 'all' : 'off'); setModel(on ? AUTO_MODEL_ID : 'gpt-5'); };
  return <main className="fixed inset-0 flex flex-col justify-end bg-paper p-4 text-ink"><p className="mb-4 text-xs text-ink-faint">Synthetic routing fixture · no provider requests</p><div className="flex gap-2">
    <ModelPicker open={open} onOpenChange={setOpen} providers={shownProviders} providerId="cloud" modelId={model} models={catalogs.cloud!} recent={[]}
      fusionActive={mode === 'all'} fusionOnly={mode === 'provider' ? 'ChatGPT' : undefined}
      fusion={(catalog) => <FusionColumn mode={mode} homeLabel="ChatGPT" onToggle={toggle} onAllowAll={() => toggle(true)}
        fusion={settings.fusion} onFusion={(fusion) => { void update({ fusion }); }}
        subagents={choice === 'auto-same-provider' || choice === 'inherit' ? 'cloud' : 'local'}
        onSubagents={(side) => { void update({ orchestration: subagentModelPatch(settings.orchestration, side === 'local' ? 'auto-local' : 'auto-same-provider') }); }}
        showSubagents catalog={catalog} onOpenModels={() => {}} />}
      onProvider={() => {}} onModel={(_pid, id) => { setMode('off'); setModel(id); }} />
  </div></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
