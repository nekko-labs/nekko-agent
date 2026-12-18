// The chat's model picker with a local Model Server whose base runs with a
// draft: the base's row shows the pairing and the draft has no row of its own,
// and a connected computer's Model Server is hidden while this machine runs
// its own (#5238). Network-free: every bridge call is local.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { ModelPicker } from '../src/renderer/components/agent-console/ModelPicker';
import { useStore } from '../src/renderer/store';

const providers: ProviderConfig[] = [
  { id: 'local', kind: 'llamacpp', label: 'Nekko Agent engine', enabled: true, baseUrl: 'http://127.0.0.1:11500/v1' },
  { id: 'computer:win', kind: 'openai-compat', label: 'studio-pc Model Server', enabled: true, baseUrl: 'http://127.0.0.1:5000/win/v1', computerId: 'win', ownComputerId: 'this' },
];
const catalog: Record<string, ModelInfo[]> = {
  local: [
    { id: 'qwen4-35b', providerId: 'local', name: 'Qwen4-35B-A3B', details: { path: 'C:\\models\\Qwen4-35B-A3B-Q4_K_M.gguf' }, config: { draftModelId: 'dflash2', contextTokens: 32768 } },
    { id: 'dflash2', providerId: 'local', name: 'Qwen4-35B-A3B-DFlash2', details: { path: 'C:\\models\\Qwen4-35B-A3B-DFlash2.gguf' } },
    { id: 'qwen35-9b', providerId: 'local', name: 'Qwen3.5-9B-Q4_K_M', details: { path: 'C:\\models\\Qwen3.5-9B-Q4_K_M.gguf' } },
  ],
  'computer:win': [
    { id: 'win-model', providerId: 'computer:win', name: 'studio-pc model' },
  ],
};
Object.assign(window, { nekko: {
  listModels: async (id: string) => catalog[id] ?? [],
  getLimits: async () => null,
  getLimitsProblem: async () => null,
  onLimitsUpdated: () => () => {},
  updateSettings: async (patch: object) => useStore.setState((s) => ({ settings: { ...s.settings!, ...patch } })),
} });
useStore.setState({ settings: { providers, favoriteModels: [] } as never, refreshSettings: async () => {} });

function Fixture() {
  const [open, setOpen] = useState(false);
  return <main className="relative h-dvh bg-paper text-ink">
    <div className="absolute inset-x-4 top-4">
      <ModelPicker providers={providers} providerId="local" modelId="qwen4-35b" models={catalog.local}
        open={open} onOpenChange={setOpen} expanded
        onProvider={() => {}} onModel={() => {}} />
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
Object.assign(window, { fixture: { open: () => {} } });