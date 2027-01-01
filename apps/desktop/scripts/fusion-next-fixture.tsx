import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AUTO_MODEL_ID, pickAcrossProviders } from '@nekko-agent/shared';
import type { AppSettings, ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { FusionColumn } from '../src/renderer/components/agent-console/FusionColumn';
import { ModelPicker } from '../src/renderer/components/agent-console/ModelPicker';
import { EffortSection } from '../src/renderer/components/ChatMetrics';
import { useStore } from '../src/renderer/store';
import { resolveThemeAppearance } from '../src/renderer/themeMode';
import '../src/renderer/styles.css';

// Which model answers next while Fusion chooses. The base revision ignores the new props;
// `before` also leaves out the effort choices ChatPane did not pass then.
const before = new URLSearchParams(location.search).has('before');
const providers: ProviderConfig[] = [
  { id: 'claude', kind: 'claude-code', label: 'Claude', baseUrl: '', enabled: true },
  { id: 'local', kind: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', enabled: true },
];
const effort = { levels: ['low', 'medium', 'high', 'xhigh', 'max'].map((e) => ({ effort: e })), default: 'medium' } as ModelInfo['effort'];
const claude: ModelInfo[] = [['claude-opus-5-6', 'Claude Opus 5.6'], ['claude-sonnet-5-6', 'Claude Sonnet 5.6'], ['claude-fable-5-2', 'Claude Fable 5.2'], ['claude-haiku-5-5', 'Claude Haiku 5.5']]
  .map(([id, name]) => ({ id: id!, name: name!, providerId: 'claude', effort }));
const catalogs: Record<string, ModelInfo[]> = { claude, local: [{ id: 'qwen3.5-32b', name: 'Qwen 3.5 32B', providerId: 'local', loaded: true }] };
const settings = { providers, favoriteModels: [], workspaces: [], effort: 'medium', orchestration: { strategy: 'balanced', maxDepth: 2, maxParallel: 2, subagentModel: 'auto' } } as unknown as AppSettings;
Object.assign(window, { nekko: {
  listModels: async (id: string) => catalogs[id] ?? [], getLimits: async () => null, getLimitsProblem: async () => null, onLimitsUpdated: () => () => {},
  oauthStatus: async () => null, onOAuthStatus: () => () => {}, updateSettings: async () => settings,
} });
useStore.setState({ providers, settings, refreshProviders: async () => {}, refreshSettings: async () => {}, setView: () => {} } as never);
const appearance = resolveThemeAppearance(undefined, true);
document.documentElement.dataset.theme = appearance.mode;
if (appearance.presetId) document.documentElement.dataset.preset = appearance.presetId;
document.documentElement.style.setProperty('--accent', appearance.accent);
document.documentElement.style.setProperty('--accent2', appearance.accent2);

function Fixture() {
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState('Thanks, looks good');
  Object.assign(window, { fusionNext: { setDraft } });
  const next = pickAcrossProviders(providers.map((p) => ({ providerId: p.id, providerLabel: p.label, models: catalogs[p.id]!, local: p.id === 'local', ...(p.id === 'claude' ? { subscriptionKey: 'k' } : {}) })), draft,
    { homeProviderId: 'claude', switchOnCapacity: true, strategy: 'balanced', lead: 'cloud' }) ?? undefined;
  const props = before ? {} : { next };
  return <main className="fixed inset-0 flex flex-col justify-end gap-2 bg-paper p-4 text-ink">
    <p className="text-sm text-ink" data-draft>{draft}</p>
    <ModelPicker open={open} onOpenChange={setOpen} providers={providers} providerId="claude" modelId={AUTO_MODEL_ID} models={claude}
      recent={['claude::claude-opus-5-6', 'claude::claude-haiku-5-5']} fusionActive {...(before ? {} : { fusionNext: next })}
      footer={<div className="menu-divider mt-1 shrink-0 px-1"><EffortSection modelId={next?.modelId} metadata={before ? undefined : effort} /></div>}
      fusion={(catalog) => <FusionColumn mode="all" homeLabel="Claude" {...props} onToggle={() => {}} onAllowAll={() => {}} fusion={undefined} onFusion={() => {}}
        subagents="cloud" onSubagents={() => {}} showSubagents subagentNote="Claude Code runs its own subagents, on Claude models." catalog={catalog} onOpenModels={() => {}} />}
      onProvider={() => {}} onModel={() => {}} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
