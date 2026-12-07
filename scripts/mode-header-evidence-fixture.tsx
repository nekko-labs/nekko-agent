import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../apps/desktop/src/renderer/store';
import { ModePanel } from '../apps/desktop/src/renderer/components/ModePanel';
import '../apps/desktop/src/renderer/styles.css';

// Synthetic only: no host, credentials, filesystem, provider or network.
let record: any = { id: 'fixture', title: 'Synthetic chat', messages: [], createdAt: 1, updatedAt: 1, executionMode: 'worktree', gitIsolation: true, mode: 'ask', workMode: 'default', workspaceId: 'w1' };
const calls: any[] = [];
let settings: any = {
  defaultChatMode: 'ask', gitManagement: { mode: 'worktree' }, theme: 'dark', effort: 'normal',
  workspaces: [{ id: 'w1', name: 'agent-nekko', path: '/code/agent-nekko', addedAt: 1 }],
  mcpServers: [], connectors: [],
  savedModes: [{ id: 'careful', name: 'Careful', icon: 'sparkle', options: { executionMode: 'worktree', gitIsolation: true, mode: 'ask', disabledTools: [], workMode: 'default' } }],
};
const bridge: any = {
  setSessionOptions: async (id: string, patch: any) => { calls.push({ id, patch }); record = { ...record, ...patch }; return { ...record }; },
  updateSettings: async (p: any) => { calls.push({ settings: p }); settings = { ...settings, ...p }; useStore.setState({ settings } as any); return settings; },
  listTools: async () => [],
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
useStore.setState({ settings, toasts: [], refreshSettings: async () => {} } as any);
function Fixture() {
  const [session, setSession] = useState<any>({ ...record, incognito: true });
  Object.assign(window, { evidence: { calls, record: () => record, settings: () => settings, set: (p: any) => setSession((record = { ...record, ...p })) } });
  return <main data-evidence-route="mode-panel-header" className="bg-paper" style={{ height: '100vh', padding: 16 }}>
    <ModePanel session={session} isCloudModel={false} onChange={(s) => s && setSession(s)} onSandboxSetup={() => {}} style={{ position: 'static', width: '100%' }} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);