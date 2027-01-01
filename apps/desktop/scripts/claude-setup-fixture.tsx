import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CLAUDE_POLICY, type ProviderConfig } from '@nekko-agent/shared';
import { AddProvider } from '../src/renderer/components/providers/AddProvider';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

// Synthetic identities and keys only. No host, Claude process or external requests.
const providers: ProviderConfig[] = [
  { id: 'personal', kind: 'claude-code', label: 'Personal', baseUrl: '', enabled: true },
  { id: 'work', kind: 'claude-code', label: 'Work', baseUrl: '', enabled: true, claudeCode: { account: 'work' } },
  { id: 'production', kind: 'anthropic', label: 'Production', baseUrl: 'https://api.anthropic.com', enabled: true, apiKey: 'synthetic-secret-never-render', workspaceId: 'workspace-prod' },
  { id: 'sandbox', kind: 'anthropic', label: 'Sandbox', baseUrl: 'https://api.anthropic.com', enabled: true, apiKey: 'synthetic-secret-never-render' },
  { id: 'aws', kind: 'bedrock', label: 'Client AWS', baseUrl: 'https://bedrock-mantle.us-east-1.api.aws/anthropic', enabled: true },
];
const models = (id: string) => ['personal', 'work'].includes(id)
  ? ['opus', 'sonnet'].map(m => ({ id: m, providerId: id, name: m === 'opus' ? 'Opus' : 'Sonnet' }))
  : id === 'aws' ? [] : [{ id: 'claude-sonnet-4-6', providerId: id, name: 'Sonnet 4.6' }];
const calls: unknown[] = [];
// Folders the sandbox has "signed in", and who the next sign-in turns out to be.
const signedIn: Record<string, string> = {};
const fx: { next: string | null; installed: boolean } = { next: null, installed: true };
const people: Record<string, object> = {
  same: { email: 'alex@example.test', orgName: 'Personal', orgId: 'org-personal', subscriptionType: 'max' },
  northwind: { email: 'alex@northwind.test', orgName: 'Northwind', orgId: 'org-northwind', subscriptionType: 'team' },
  globex: { email: 'alex@globex.test', orgName: 'Globex', orgId: 'org-globex', subscriptionType: 'enterprise' },
};
const status = (id = 'personal') => ({ installed: true, version: '2.1.319', loggedIn: true, authMethod: 'claude.ai', auth: 'subscription', email: 'alex@example.test', orgName: id === 'work' ? 'Example organization' : 'Personal', orgId: id === 'work' ? 'org-work' : 'org-personal', subscriptionType: id === 'work' ? 'team' : 'max' });
Object.assign(window, { nekko: {
  listModels: async (id: string) => models(id),
  getLimits: async () => null,
  getLimitsProblem: async () => null,
  onLimitsUpdated: () => () => {},
  getClaudeCodeStatus: async (id?: string, account?: string) => {
    calls.push({ status: { id, account } });
    if (!fx.installed) return { installed: false };
    if (account === 'client-a') return { ...status('work'), orgId: 'client-a', orgName: 'Previous organization' };
    if (account === 'client-b') await new Promise(resolve => setTimeout(resolve, 900));
    if (account && signedIn[account]) return { ...status(), ...people[signedIn[account]] };
    return account ? { installed: true, version: '2.1.319', loggedIn: false } : status(id);
  },
  getClaudePolicy: async () => ({ policy: CLAUDE_POLICY }),
  createTerminal: async (opts: { claudeAccount?: string }) => {
    calls.push({ terminal: opts });
    const [who, folder] = [fx.next, opts.claudeAccount];
    if (who && folder) setTimeout(() => { signedIn[folder] = who; }, 1500);
    return { id: 'fixture-terminal' };
  },
  runInTerminal: async (_id: string, command: string) => { calls.push({ run: command }); },
  saveProvider: async (p: unknown) => { calls.push({ saved: p }); },
  testProviderConfig: async () => ({ ok: true, message: 'Synthetic success' }),
} });
useStore.setState({ providers, settings: { providers, theme: 'dark', themePreset: 'x-plum-dark' } as never, refreshProviders: async () => {} });
useStore.getState().applyTheme();
function Fixture() {
  const [scene, setScene] = useState('subscription');
  Object.assign(window, { integration: { calls, fx, signedIn, show: setScene } });
  return <main className="bg-paper text-ink" style={{ padding: 20, minHeight: '100vh' }}>
    <div style={{ maxWidth: 560, margin: '0 auto' }}>
      <h1 className="mb-3 text-lg font-semibold">Connect Claude</h1>
      <AddProvider key={scene} fixedKind={scene === 'api' ? 'anthropic' : 'claude-code'} onDone={() => {}} />
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
