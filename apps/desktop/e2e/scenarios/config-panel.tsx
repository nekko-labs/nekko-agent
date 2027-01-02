// The Configurations panel of a chat with many folders, tools and apps, five connected computers and a fleet. Synthetic data only.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppSettings, ComputerStatus, InstalledPlugin, PluginContribution, Session } from '@nekko-agent/shared';
import { STARTER_MODES, connectorServerId } from '@nekko-agent/shared';
import '../../src/renderer/styles.css';

const calls: unknown[][] = [];
const now = Date.now();
const query = new URLSearchParams(location.search);
let failing = false;

const names = ['acme-app', 'acme-site', 'api-gateway', 'billing', 'blog', 'brand-kit', 'checkout', 'client-portal', 'cookbook', 'dashboards', 'design-tokens', 'docs', 'email-templates', 'exports', 'field-notes', 'fonts', 'garden-log', 'handbook', 'icons', 'importer', 'invoices', 'job-runner', 'kiosk', 'labels', 'landing', 'ledger', 'maps', 'metrics', 'mobile', 'newsletter', 'notebooks', 'onboarding', 'parser', 'photos', 'playground', 'receipts', 'reports', 'scheduler', 'search', 'storefront'];
const workspaces = [
  ...names.map((name, i) => ({ id: name, name, path: `/Users/sample/${i % 3 ? 'code' : i % 2 ? 'work/clients' : 'Documents'}/${name}`, addedAt: i })),
  ...['acme/mobile-kit', 'acme/infra'].map((fullName, i) => ({ id: fullName, name: fullName.split('/')[1]!, path: `/Users/sample/nekko-repos/${fullName}`, addedAt: 50 + i, repo: { provider: 'github' as const, fullName, cloneUrl: '', webUrl: '' } })),
];
let settings = {
  workspaces, mcpServers: [{ id: 'notes', name: 'Team notes', enabled: true, command: 'notes-mcp', args: [] }, { id: 'status', name: 'Status page', enabled: true, url: 'https://status.example.com/mcp' }],
  connectors: [{ kind: 'github', connected: true }, { kind: 'gmail', connected: true }, { kind: 'slack', connected: true }, { kind: 'linear', connected: true }],
  providers: [{ id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, baseUrl: '' }], defaultChatMode: 'guardrails', gitManagement: { mode: 'worktree' }, effort: 'normal', experimental: { fleet: true },
  savedModes: [{ id: 'evenings', name: 'Evenings', icon: 'sparkle', options: { ...STARTER_MODES[0]!.options, mode: 'guardrails' } }, ...STARTER_MODES], defaultSavedModeId: 'evenings',
  prompts: [{ id: 'style', name: 'House style', body: 'Short sentences.' }, { id: 'tests', name: 'Write the test first', body: 'Start with a failing test.' }], defaultWorkspaceIds: ['acme-app'], profiles: [{ id: 'work', name: 'Work' }], pinnedViews: ['fleet'], views: { fleet: true },
} as unknown as AppSettings;

const builtIn: [string, string][] = [['read_file', 'Read a file'], ['write_file', 'Write a file'], ['edit_file', 'Edit a file'], ['glob', 'Find files'], ['grep', 'Search in files'], ['list_dir', 'List a folder'], ['bash', 'Run a command'], ['start_process', 'Start a process'], ['read_process', 'Read a process'], ['kill_process', 'Stop a process'], ['fetch_url', 'Read a page'], ['browser', 'Use the browser'], ['capture', 'Take a screenshot'], ['generate_image', 'Make an image'], ['spawn_agent', 'Start a subagent'], ['update_plan', 'Keep a plan'], ['remember', 'Save a note']];
let plugins: InstalledPlugin[] = [{ id: 'com.example.charts', name: 'Chart maker', version: '1.2.0', level: 'mod', enabled: true, permissions: [], showsLevel: true, contentHash: '', fingerprint: '', verified: true, installedAt: now - 9 * 86400_000 } as unknown as InstalledPlugin];
const contributions = (): PluginContribution[] => plugins.map((p) => ({ kind: 'connector', id: `${p.id}:charts`, part: 'charts', label: 'Charts', from: { plugin: p.id, name: p.name }, detail: { command: 'charts', args: ['serve'] } }) as unknown as PluginContribution);
// As in the engine: the tools of a removed plugin stay listed until the servers are asked again.
let connected = plugins;
const chartTools = () => connected.flatMap((p) => ['draw_chart', 'export_svg', 'list_styles'].map((t) => ({ name: `mcp__${connectorServerId(`${p.id}:charts`)}__${t}`, description: t === 'draw_chart' ? 'Draws a line, bar or scatter chart from rows of data and returns a picture.' : `Chart maker: ${t.replace('_', ' ')}` })));
// This server connects, and brings its tool, only once its status is asked for.
let asked = false;
const tools = () => [...builtIn.map(([name, description]) => ({ name, description })), ...chartTools(), { name: 'mcp__notes__search', description: 'Search the notes' }, { name: 'mcp__notes__add', description: 'Add a note' }, { name: 'mcp__status__incidents', description: 'List incidents' }, ...(asked ? [{ name: 'mcp__notes__tidy', description: 'Tidy the notes' }] : [])];

let session = { id: 'chat', title: 'New chat', createdAt: now, updatedAt: now, messages: [], mode: 'guardrails', executionMode: 'worktree', gitIsolation: true, providerId: 'openai', modelId: 'gpt-5.5', savedModeId: 'evenings', workspaceId: 'acme-app', supportingWorkspaceIds: ['acme/infra', 'docs'] } as unknown as Session;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const api: Record<string, unknown> = {
  listTools: async () => tools(),
  listPlugins: async () => plugins,
  pluginContributions: async () => ({ items: contributions() }),
  removePlugin: async (id: string) => { calls.push(['removePlugin', id]); plugins = plugins.filter((p) => p.id !== id); },
  getMcpStatus: async () => { calls.push(['mcpStatus']); asked = true; connected = plugins; return [{ id: 'notes', connected: true, tools: 2 }, { id: 'status', connected: false, error: 'No answer from status.example.com' }, { id: connectorServerId('com.example.charts:charts'), connected: true }]; },
  listSkills: async () => [{ name: 'review', description: 'Reviews a change before it goes out', source: 'user', enabled: true }, { name: 'release-notes', description: 'Writes the notes for a release', source: 'user', enabled: true }],
  setSessionOptions: async (_id: string, patch: object) => { calls.push(['options', patch]); await wait(60); if (failing) throw new Error('The engine did not answer.'); session = { ...session, ...patch }; return session; },
  setSessionWorkspace: async (_id: string, workspaceId: string | null) => { session = { ...session, workspaceId: workspaceId ?? undefined }; return session; },
  setSessionSupportingWorkspaces: async (_id: string, ids: string[]) => { session = { ...session, supportingWorkspaceIds: ids }; return session; },
  getSession: async () => session,
  updateSettings: async (patch: object) => { calls.push(['settings', patch]); settings = { ...settings, ...patch }; return settings; },
  getSettings: async () => settings,
  disconnectConnector: async (kind: string) => { calls.push(['disconnect', kind]); settings = { ...settings, connectors: settings.connectors!.filter((c) => c.kind !== kind) }; },
  cloudStatus: async () => ({ signedIn: query.get('fleet') !== 'off', account: { email: 'sample@example.com', plan: 'pro' }, sync: {} }),
};
(window as unknown as { nekko: unknown }).nekko = new Proxy(api, { get: (t, k: string) => (k in t ? t[k] : k.startsWith('on') ? () => () => {} : async (...a: unknown[]) => { calls.push([k, ...a]); return null; }) });

async function start() {
  const { useStore } = await import('../../src/renderer/store');
  const { useFleet } = await import('../../src/renderer/fleet');
  const { ChatControls } = await import('../../src/renderer/components/ChatControls');
  const { ChatProfileContext } = await import('../../src/renderer/chatProfileSettings');
  const { applyEvent, clearLiveRun } = await import('../../src/renderer/liveRuns');
  const { openRepoBrowser } = await import('../../src/renderer/chatOpeners');
  const computers = ([['studio', 'Studio', 'desktop', 'online'], ['laptop', 'Travel laptop', 'laptop', 'online'], ['rack', 'Rack', 'server', 'online'], ['mini', 'Mini', 'desktop', 'offline'], ['attic', 'Attic', 'server', 'online']] as const)
    .map(([id, name, icon, state]) => ({ id, name, icon, state, route: null, read: true, change: true, owner: true }) as unknown as ComputerStatus);
  const sessions = ['ledger', 'search', 'photos'].map((workspaceId, i) => ({ id: `old-${i}`, title: workspaceId, workspaceId, updatedAt: now - i * 1000, createdAt: now }));
  useStore.setState({ settings, providers: settings.providers, providersLoaded: true, sessions, sessionsLoaded: true, computers, computerCatalogs: { studio: { workspaces: [{ id: 'site', name: 'website', path: '/code/website' }, { id: 'infra', name: 'infra', path: '/code/infra' }] } }, terminals: [], refreshSettings: async () => { useStore.setState({ settings }); }, refreshSessions: async () => {} } as unknown as Parameters<typeof useStore.setState>[0]);
  useFleet.getState().load('default');
  useFleet.setState({ hosts: { studio: { model: 'qwen3-30b', tier: 'Standard', dedicated: false }, rack: { model: 'qwen3-8b', tier: 'Standard', dedicated: false } } } as unknown as Parameters<typeof useFleet.setState>[0]);

  function Host() {
    const [shown, setShown] = useState(session);
    const [profile, setProfile] = useState<string | null>(null);
    Object.assign(window, { host: { become: (id: string) => { session = { ...session, id }; setShown(session); }, profile: setProfile } });
    return <main style={{ height: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', background: 'var(--paper)', color: 'var(--ink)' }}>
      <div style={{ width: 'min(760px, 100% - 24px)', margin: '0 auto', paddingBottom: 20 }}>
        <div style={{ borderRadius: 20, background: 'var(--surface)', boxShadow: 'var(--shadow-card)', padding: '20px 20px 48px', color: 'var(--ink-faint)', fontSize: 14 }}>Ask for anything</div>
        <div style={{ display: 'flex', gap: 8, paddingTop: 8 }}><ChatProfileContext.Provider value={profile}><ChatControls session={shown} isCloudModel modelId={shown.modelId} providerId={shown.providerId} onChange={(s) => { if (s) { session = s; setShown(s); } }} only="mode" /></ChatProfileContext.Provider></div>
      </div>
    </main>;
  }
  createRoot(document.getElementById('root')!).render(<Host />);
  Object.assign(window, { integration: { calls, fail: (on: boolean) => { failing = on; }, session: () => session,
    repos: () => openRepoBrowser(session.id), busy: (on: boolean) => (on ? applyEvent({ type: 'text', sessionId: session.id, delta: 'Working' } as unknown as Parameters<typeof applyEvent>[0]) : clearLiveRun(session.id)),
  } });
}
start().catch((e) => { document.body.dataset.e2eError = String(e); });
