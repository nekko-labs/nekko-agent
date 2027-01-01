import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AcpAppStatus, ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { ModelPicker } from '../src/renderer/components/agent-console/ModelPicker';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

// Synthetic only: saved agent apps (the chat is on one), installed apps that
// have no provider yet, a Claude login and a local server. The picker lists the
// models and none of the apps. No host, no app process, no network.
const saved: ProviderConfig[] = [
  { id: 'personal', kind: 'claude-code', label: 'Claude subscription', baseUrl: '', enabled: true },
  { id: 'lm', kind: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', enabled: true },
  { id: 'acp-opencode', kind: 'acp-agent', label: 'OpenCode', baseUrl: '', enabled: true, acpAgent: { appId: 'opencode' } },
  { id: 'acp-qwen-code', kind: 'acp-agent', label: 'Qwen Code', baseUrl: '', enabled: true, acpAgent: { appId: 'qwen-code' } },
  // A Google AI plan runs through Antigravity CLI: the one agent app the picker lists, under its plan.
  { id: 'acp-antigravity', kind: 'acp-agent', label: 'Antigravity CLI', baseUrl: '', enabled: true, acpAgent: { appId: 'antigravity' } },
];
const apps: AcpAppStatus[] = [
  { id: 'opencode', name: 'OpenCode', installed: true, path: 'C:/npm/opencode.cmd', preview: false, unattended: true },
  { id: 'hermes', name: 'Hermes Agent', installed: true, path: 'C:/hermes/hermes.exe', preview: false, unattended: true },
  { id: 'copilot', name: 'Copilot CLI', installed: true, path: 'C:/npm/copilot.cmd', preview: true, unattended: false },
  { id: 'qwen-code', name: 'Qwen Code', installed: false, path: null, preview: false, unattended: true },
  { id: 'codex', name: 'Codex CLI', installed: false, path: null, preview: false, unattended: false },
];
const catalog: Record<string, ModelInfo[]> = {
  personal: [{ id: 'claude-opus-5-5', providerId: 'personal', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', providerId: 'personal', name: 'Claude Sonnet 5.5' }],
  lm: [{ id: 'qwen3-8b', providerId: 'lm', name: 'Qwen3 8B', loaded: true }],
  'acp-opencode': [{ id: 'default', providerId: 'acp-opencode', name: 'OpenCode' }],
  'acp-qwen-code': [{ id: 'default', providerId: 'acp-qwen-code', name: 'Qwen Code' }],
  'acp-hermes': [{ id: 'default', providerId: 'acp-hermes', name: 'Hermes Agent' }],
  'acp-antigravity': [{ id: 'default', providerId: 'acp-antigravity', name: 'Antigravity CLI' }],
};
const calls: unknown[] = [];
let acpAsked = 0;
Object.assign(window, { nekko: {
  listModels: async (id: string) => catalog[id] ?? [],
  acpApps: async () => { acpAsked += 1; return apps; },
  saveProvider: async (p: ProviderConfig) => { calls.push({ saved: p.id, kind: p.kind, appId: p.acpAgent?.appId }); (window as any).integration.addProvider(p); return [...saved, p]; },
  getLimits: async () => null,
  getLimitsProblem: async () => null,
  onLimitsUpdated: () => () => {},
  getClaudeCodeStatus: async () => ({ installed: true, version: '2.1.319', loggedIn: true, authMethod: 'claude.ai', auth: 'subscription', email: 'alex@example.test', orgName: 'Personal', subscriptionType: 'max' }),
  oauthStatus: async () => ({ connected: false }),
  onOAuthStatus: () => () => {},
  updateSettings: async () => ({}),
} });
useStore.setState({ providers: saved, settings: { providers: saved, favoriteModels: [] } as never, refreshProviders: async () => {}, refreshSettings: async () => {} } as never);

function Fixture() {
  const [providerId, setProvider] = useState('acp-opencode');
  const [modelId, setModel] = useState('default');
  const [open, setOpen] = useState(true);
  const [list, setList] = useState(saved);
  Object.assign(window, { integration: { calls, get acpAsked() { return acpAsked; }, selection: () => ({ providerId, modelId }), open: () => setOpen(true), close: () => setOpen(false), addProvider: (p: ProviderConfig) => setList((l) => [...l, p]) } });
  return <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 16, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <ModelPicker open={open} onOpenChange={setOpen} providers={list} providerId={providerId} modelId={modelId} models={catalog[providerId] ?? []} recent={[]}
        onProvider={(id) => { calls.push({ provider: id }); setProvider(id); }}
        onModel={(id, model) => { calls.push({ provider: id, model }); setProvider(id); setModel(model); }} />
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
