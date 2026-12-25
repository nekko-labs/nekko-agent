import React from 'react';
import { createRoot } from 'react-dom/client';
import { ModePanel } from '../src/renderer/components/ModePanel';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

// The real Configurations panel on synthetic folders and repositories (#5849). No host, git or network.
const folder = (id: string, name: string) => ({ id, name, path: `/Users/alex/code/${name}`, addedAt: 0 });
const repo = (id: string, provider: string, fullName: string) => ({ id, name: fullName.split('/')[1], path: `/Users/alex/nekko-repos/${fullName}`, addedAt: 0, repo: { provider, fullName, webUrl: `https://example.invalid/${fullName}` } });
const workspaces = [folder('notes', 'design-notes'), folder('site', 'marketing-site'), folder('scripts', 'scripts'), repo('atlas', 'github', 'acme/atlas'), repo('docs', 'github', 'acme/docs'), repo('infra', 'gitlab', 'platform/infra')];
const base = { id: 's1', title: 'Fix the invoice totals', createdAt: 0, updatedAt: 0, messages: [], mode: 'agent', executionMode: 'worktree', providerId: 'engine', modelId: 'qwen4-35b-a3b' };
const chats: Record<string, object> = {
  several: { workspaceId: 'notes', supportingWorkspaceIds: ['atlas', 'docs'] },
  many: { workspaceId: 'notes', supportingWorkspaceIds: ['site', 'scripts', 'atlas', 'docs', 'infra'] },
  none: {},
};
let current: any = { ...base, ...chats.several };
const set = (patch: object) => { current = { ...current, ...patch }; useStore.setState({ sessions: [current] } as never); return current; };
(window as any).nekko = new Proxy({
  setSessionWorkspace: async (_: string, id?: string) => set({ workspaceId: id }),
  setSessionSupportingWorkspaces: async (_: string, ids: string[]) => set({ supportingWorkspaceIds: ids }),
  listTools: async () => [],
}, { get(target, key: string) { return key in target ? target[key as keyof typeof target] : key.startsWith('on') ? () => () => {} : async () => null; } });

const providers = [{ id: 'engine', kind: 'llamacpp', name: 'Nekko Engine', label: 'Nekko Engine', enabled: true, baseUrl: 'http://127.0.0.1:1/v1' }];
useStore.setState({
  sessions: [current], sessionsLoaded: true, settingsLoaded: true, computers: [], providers, providersLoaded: true,
  settings: { workspaces, defaultWorkspaceIds: ['notes', 'atlas'], connectors: [{ kind: 'github', connected: true }], providers, mcpServers: [], defaultChatMode: 'guardrails', prompts: [], savedModes: [], showTips: false },
  refreshSettings: async () => {}, refreshSessions: async () => {},
} as never);

function Fixture() {
  const [session, setSession] = React.useState(current);
  const [epoch, setEpoch] = React.useState(0);
  Object.assign(window, { integration: {
    show: (chat: string, view: string, theme: string) => {
      document.documentElement.dataset.theme = theme;
      useStore.setState((s) => ({ settings: { ...s.settings, configPanelView: view } }) as never);
      current = { ...base, ...chats[chat] };
      useStore.setState({ sessions: [current] } as never);
      setSession(current);
      setEpoch((n) => n + 1);
    },
    chat: () => ({ main: current.workspaceId, supporting: current.supportingWorkspaceIds ?? [] }),
  } });
  return <main className="bg-paper text-ink" style={{ minHeight: '100vh' }}>
    <ModePanel key={epoch} session={session} isCloudModel={false} modelId={session.modelId} providerId={session.providerId} onChange={(next: any) => { current = next; setSession(next); }} onSandboxSetup={() => {}} style={{ left: 12, top: 12, width: 'min(980px, calc(100vw - 24px))', maxHeight: 'calc(100vh - 24px)' }} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
