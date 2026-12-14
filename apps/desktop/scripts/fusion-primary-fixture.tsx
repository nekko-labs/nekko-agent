import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AUTO_MODEL_ID } from '@nekko-agent/shared';
import type { AppSettings, ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { FusionColumn } from '../src/renderer/components/agent-console/FusionColumn';
import { ModelPicker } from '../src/renderer/components/agent-console/ModelPicker';
import { useStore } from '../src/renderer/store';
import { resolveThemeAppearance } from '../src/renderer/themeMode';
import '../src/renderer/styles.css';

// Shared inputs for both revisions. The fixture mounts the picker and column,
// not ChatPane; the selection callbacks below model each revision's chat state.
const before = new URLSearchParams(location.search).has('before');
const providers: ProviderConfig[] = [
  { id: 'cloud', kind: 'chatgpt', label: 'ChatGPT · Personal', baseUrl: 'https://chatgpt.com', enabled: true },
  { id: 'local', kind: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', enabled: true },
];
const catalogs: Record<string, ModelInfo[]> = {
  cloud: ['gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-4.1', 'gpt-4.1-mini', 'o3', 'gpt-4o-mini'].map((id) => ({ id, providerId: 'cloud', name: id })),
  local: [
    { id: 'qwen3.5-32b', name: 'Qwen 3.5 32B', providerId: 'local', loaded: true },
    { id: 'qwen3.5-9b', name: 'Qwen 3.5 9B', providerId: 'local' },
    { id: 'qwen3-8b', name: 'Qwen 3 8B', providerId: 'local' },
    { id: 'custom-coder', name: 'Local coding model', providerId: 'local' },
  ],
};
let settings = { providers, favoriteModels: ['local::qwen3.5-32b'], workspaces: [],
  orchestration: { strategy: 'balanced', maxDepth: 2, maxParallel: 2, subagentModel: 'auto' } } as AppSettings;
Object.assign(window, { nekko: {
  listModels: async (id: string) => catalogs[id] ?? [], getLimits: async () => null,
  getLimitsProblem: async () => null, onLimitsUpdated: () => () => {},
  oauthStatus: async () => null, onOAuthStatus: () => () => {},
  updateSettings: async (patch: Partial<AppSettings>) => {
    settings = { ...settings, ...patch }; useStore.setState({ settings }); return settings;
  },
} });
useStore.setState({ providers, settings, refreshProviders: async () => {}, refreshSettings: async () => {}, setView: () => {} } as never);
const appearance = resolveThemeAppearance(undefined, matchMedia('(prefers-color-scheme: dark)').matches);
document.documentElement.dataset.theme = appearance.mode;
if (appearance.presetId) document.documentElement.dataset.preset = appearance.presetId;
document.documentElement.style.setProperty('--accent', appearance.accent);
document.documentElement.style.setProperty('--accent2', appearance.accent2);

function Fixture() {
  const current = useStore((s) => s.settings)!;
  const [open, setOpen] = useState(true);
  const [mode, setMode] = useState<'off' | 'all'>('off');
  const [selection, setSelection] = useState({ providerId: 'cloud', modelId: 'gpt-5' });
  const { providerId, modelId } = selection;
  const [hasPrimary, setHasPrimary] = useState(false);
  const toggle = (on: boolean) => {
    setMode(on ? 'all' : 'off');
    if (before || (on && !hasPrimary)) setSelection({ providerId: 'cloud', modelId: on ? AUTO_MODEL_ID : 'gpt-5' });
  };
  Object.assign(window, { fusionPrimaryEvidence: { state: () => ({ mode, providerId, modelId }) } });
  return <main className="fixed inset-0 flex flex-col justify-end bg-paper p-4 text-ink">
    <ModelPicker open={open} onOpenChange={setOpen} providers={providers} providerId={providerId} modelId={modelId}
      models={catalogs[providerId]} recent={['cloud::gpt-5-mini']} fusionActive={mode === 'all'}
      fusion={(catalog) => <FusionColumn mode={mode} homeLabel="ChatGPT" {...(!before && hasPrimary ? { onClearPrimary: () => { setHasPrimary(false); setSelection({ providerId, modelId: AUTO_MODEL_ID }); } } : {})} onToggle={toggle} onAllowAll={() => toggle(true)}
        fusion={current.fusion} onFusion={(fusion) => { void window.nekko.updateSettings({ fusion }); }}
        subagents="cloud" onSubagents={() => {}} showSubagents catalog={catalog} onOpenModels={() => {}} />}
      onProvider={() => {}} onModel={(pid, id) => {
        if (before) setMode('off');
        else setHasPrimary(mode === 'all');
        setSelection({ providerId: pid, modelId: id });
      }} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
