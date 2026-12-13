import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { EffortChipGauge, EffortSection } from '../src/renderer/components/ChatMetrics';
import { ModelPicker } from '../src/renderer/components/agent-console/ModelPicker';
import { useStore } from '../src/renderer/store';

const providers: ProviderConfig[] = [
  { id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, baseUrl: '' },
  { id: 'local', kind: 'lmstudio', label: 'LM Studio', enabled: true, baseUrl: '' },
];
const catalog: Record<string, ModelInfo[]> = {
  openai: ['gpt-6.3', 'gpt-6.4', 'gpt-6.4-mini', 'gpt-6.4-nano', 'gpt-6.4-pro', 'gpt-6.4-codex', 'gpt-6.4-chat'].map((id) => ({ id, providerId: 'openai', name: id.toUpperCase() })),
  local: Array.from({ length: 4 }, (_, i) => ({ id: `local-model-${i + 1}`, providerId: 'local', name: `Local model ${i + 1}` })),
};
Object.assign(window, { nekko: {
  listModels: async (id: string) => catalog[id] ?? [],
  getLimits: async () => null,
  getLimitsProblem: async () => null,
  onLimitsUpdated: () => () => {},
  updateSettings: async (patch: object) => useStore.setState((s) => ({ settings: { ...s.settings!, ...patch } })),
} });
useStore.setState({ settings: { providers, favoriteModels: ['openai::gpt-6.4-mini'], effort: 'normal' } as never, refreshSettings: async () => {} });

function Fixture() {
  const [selection, select] = useState({ provider: 'openai', model: 'gpt-6.3' });
  const [recent, setRecent] = useState(['openai::gpt-6.3']);
  const [open, setOpen] = useState(false);
  const effort = { modelId: selection.model };
  return <main className="relative h-dvh bg-paper text-ink">
    <div className="composer-bar absolute inset-x-5 bottom-5 flex items-center rounded-xl bg-surface p-2">
      <ModelPicker providers={providers} providerId={selection.provider} modelId={selection.model}
        models={catalog[selection.provider]} open={open} onOpenChange={setOpen} recent={recent}
        onProvider={() => {}} onModel={(provider, model) => { select({ provider, model }); setRecent((prev) => [...new Set([`${provider}::${model}`, ...prev])]); }}
        leading={<EffortChipGauge {...effort} />} footer={<div className="mt-1 shrink-0 border-t border-line px-1"><EffortSection {...effort} /></div>}
        fusion={() => <div className="px-4 text-xs">Fusion</div>} />
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
