import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { ModelPicker } from '../src/renderer/components/agent-console/ModelPicker';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

// Synthetic only: a Claude plan, this machine's engine, and a connected
// computer's Model Server (openai-compat on loopback, marked by computerId)
// serving models from two folders on that computer. No host or network.
const providers: ProviderConfig[] = [
  { id: 'personal', kind: 'claude-code', label: 'Claude subscription', baseUrl: '', enabled: true },
  { id: 'gpt', kind: 'chatgpt', label: 'ChatGPT (subscription)', baseUrl: '', enabled: true, auth: 'subscription', tokenKey: 'chatgpt:gpt' },
  { id: 'eng', kind: 'llamacpp', label: 'Nekko Agent engine', baseUrl: 'http://127.0.0.1:11500/v1', enabled: true },
  { id: 'computer:win', kind: 'openai-compat', label: 'studio-pc Model Server', baseUrl: 'http://127.0.0.1:58534/win/v1', enabled: true, computerId: 'win', apiKey: 'synthetic-secret-never-render' },
];
const remote = (file: string, location: string, root: string): ModelInfo => ({
  id: `${root}\\${file}`, providerId: 'computer:win', name: file.replace(/\.gguf$/i, ''),
  details: { location, path: `${root}\\${file}` },
});
const nekko = 'C:\\Users\\alex\\.nekko\\nekko-agent\\models';
const lms = 'C:\\Users\\alex\\.lmstudio\\models\\lmstudio-community';
const catalog: Record<string, ModelInfo[]> = {
  personal: [{ id: 'opus', providerId: 'personal', name: 'Claude Opus' }, { id: 'sonnet', providerId: 'personal', name: 'Claude Sonnet' }],
  gpt: [{ id: 'gpt-5.5', providerId: 'gpt', name: 'GPT-5.5' }],
  eng: [{ id: 'gemma-3-12b', providerId: 'eng', name: 'Gemma 3 12B', loaded: true }],
  'computer:win': [
    remote('Codestral-22B-v0.1-Q4_K_M.gguf', 'Nekko Agent', nekko),
    remote('Qwen3-30B-A3B-Instruct-Q4_K_M.gguf', 'Nekko Agent', nekko),
    remote('Qwen3-8B-Q4_K_M.gguf', 'Nekko Agent', nekko),
    remote('flux-2-dev-Q4_0.gguf', 'LM Studio', lms),
  ],
};
Object.assign(window, { nekko: {
  listModels: async (id: string) => catalog[id] ?? [],
  getLimits: async () => null,
  getLimitsProblem: async () => null,
  onLimitsUpdated: () => () => {},
  getClaudeCodeStatus: async () => ({ installed: true, version: '2.1.319', loggedIn: true, authMethod: 'claude.ai', auth: 'subscription', email: 'alex@example.test', subscriptionType: 'max' }),
  oauthStatus: async () => ({ tokenKey: 'chatgpt:gpt', connected: true, accountEmail: 'alex@example.test' }),
  onOAuthStatus: () => () => {},
  updateSettings: async () => ({}),
} });
useStore.setState({ providers, settings: { providers, favoriteModels: [] } as never, refreshProviders: async () => {}, refreshSettings: async () => {} } as never);

function Fixture() {
  const [providerId, setProvider] = useState('personal');
  const [modelId, setModel] = useState('opus');
  const [open, setOpen] = useState(true);
  return <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 16, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <ModelPicker open={open} onOpenChange={setOpen} providers={providers} providerId={providerId} modelId={modelId} models={catalog[providerId]} recent={[]}
        onProvider={setProvider} onModel={(id, model) => { setProvider(id); setModel(model); }} />
    </div>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
