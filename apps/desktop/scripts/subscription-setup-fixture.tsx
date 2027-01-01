import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CLAUDE_POLICY, type AcpSignInStatus, type ProviderConfig } from '@nekko-agent/shared';
import { AddProvider } from '../src/renderer/components/providers/AddProvider';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

// The Google AI plan setup and the Claude subscription's account step, with a
// synthetic bridge: no Google or Claude process, no terminal, no network. The
// sandbox moves `fx.status` the way the real app's answers would.
const fx = { status: { installed: false, signedIn: false } as AcpSignInStatus, calls: [] as unknown[], asked: 0 };
const providers: ProviderConfig[] = [];
Object.assign(window, { nekko: {
  acpSignIn: async (id: string) => { fx.asked += 1; fx.calls.push({ signIn: id }); return { ...fx.status }; },
  createTerminal: async (opts: unknown) => { fx.calls.push({ terminal: opts }); return { id: `t${fx.calls.length}` }; },
  runInTerminal: async (id: string, command: string) => { fx.calls.push({ run: command, id }); },
  closeTerminal: async (id: string) => { fx.calls.push({ close: id }); },
  saveProvider: async (p: ProviderConfig) => { fx.calls.push({ saved: p }); providers.push(p); useStore.setState({ providers: [...providers] }); },
  getClaudeCodeStatus: async () => ({ installed: true, version: '2.1.319', loggedIn: true, authMethod: 'claude.ai', auth: 'subscription', email: 'alex@example.test', orgName: 'Personal', orgId: 'org-personal', subscriptionType: 'max' }),
  getClaudePolicy: async () => ({ policy: CLAUDE_POLICY }),
  listModels: async () => [],
  getLimits: async () => null,
  getLimitsProblem: async () => null,
  onLimitsUpdated: () => () => {},
  testProviderConfig: async () => ({ ok: true, message: 'Synthetic success' }),
  listTerminals: async () => [],
} });
useStore.setState({ providers, settings: { providers, theme: 'dark', themePreset: 'x-plum-dark' } as never, refreshProviders: async () => {}, activeProjectId: null } as never);

const theme = (t: 'dark' | 'light') => {
  useStore.setState((s) => ({ settings: { ...s.settings!, theme: t, themePreset: t === 'dark' ? 'x-plum-dark' : 'x-plum-white' } }));
  useStore.getState().applyTheme();
};

function Fixture() {
  const [scene, setScene] = useState<'google' | 'google-default' | 'claude'>('google');
  Object.assign(window, { fixture: { fx, show: setScene, theme } });
  return <main className="bg-paper text-ink" style={{ padding: 20, minHeight: '100vh' }}>
    <div style={{ maxWidth: 620, margin: '0 auto' }}>
      {scene === 'claude'
        ? <AddProvider key="claude" fixedKind="claude-code" onDone={() => {}} />
        : <AddProvider key={scene} scope="cloud" initialKind={scene === 'google' ? 'gemini' : undefined} onDone={() => {}} />}
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
