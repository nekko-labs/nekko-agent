import './wall-polish-chrome';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { putCachedSession } from '../src/renderer/sessionCache';
import { CommandCenterView } from '../src/renderer/views/CommandCenterView';
import { TitleBar } from '../src/renderer/components/TitleBar';
import { UpdateProvider } from '../src/renderer/components/UpdateBanner';
import { ReplyStatus } from '../src/renderer/components/agent-console/ReplyStatus';
import { Mascot, NekkoAvatar } from '../src/renderer/components/Mascot';
import { DEFAULT_WALL_STATE } from '../src/renderer/commandWall';
import { summarizeSession, type WorkspaceFolder } from '@nekko-agent/shared';
import '../src/renderer/styles.css';

// Synthetic records only. This fixture never connects to a host or daemon.
// A local runtime, so the agent window's internet toggle can block it.
const provider = { id: 'fixture', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', enabled: true, label: 'Fixture provider', auth: 'subscription', tokenKey: 'fixture' };
const models = [{ id: 'fixture-model', providerId: 'fixture', name: 'Fixture model', contextWindow: 128000 }];
const at = Date.now();
const makeSession = (id: string, title: string, workspaceId?: string) => ({
  id, title, createdAt: at, updatedAt: at, providerId: 'fixture', modelId: 'fixture-model', mode: 'agent', chatType: 'multimodal', workspaceId,
  messages: [
    { id: id + '-u', role: 'user', content: 'Summarise the synthetic fixture.', createdAt: at - 60_000 },
    { id: id + '-a', role: 'assistant', content: 'The synthetic fixture renders two agent windows and one chat that is not on the wall.', createdAt: at - 30_000,
      turnStats: { providerId: 'fixture', modelId: 'claude-opus-5-5', effort: 'medium', inputTokens: 39650, cacheReadTokens: 32_601_512, cacheWriteTokens: 642_691, outputTokens: 25540, outputMs: 164387, wallMs: 681582, calls: 53, steps: 53, stop: 'complete' } },
  ],
  attachments: [], queuedPrompts: [],
});
// Synthetic daily usage for the Budget panel: today, last week, two months ago.
const day = (offset: number) => new Date(at - offset * 86_400_000).toISOString().slice(0, 10);
const usageFixture = () => ({
  totalInput: 0, totalOutput: 0, totalCost: 0, byModel: {}, byProvider: {}, bySession: {}, bySessionCost: { alpha: 2.4 },
  daily: [{ date: day(0), input: 12000, output: 3400, cost: 0.42 }, { date: day(5), input: 80000, output: 21000, cost: 1.9 }, { date: day(60), input: 400000, output: 90000, cost: 7.5 }],
  avoidedCosts: { local: 1.23, subscription: 4.56 },
});
let records: any[] = [];
// Optional: what each session is waiting on a person for (a question on the wall).
let pendingFixture: Record<string, any> = {};
let expiredFixture = false;
let nextFolder: string | null = null;
let blockedFolder: string | null = null;
let connectedFolders: WorkspaceFolder[] = [];
const claude = { id: 'claude-sub', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', enabled: true, label: 'Claude subscription', auth: 'subscription', tokenKey: 'claude' };
const calls: any[] = [];
const bridge: any = {
  createSession: async (workspaceId: string) => { calls.push({ method: 'create', workspaceId }); const s = makeSession(`new-${records.length}`, 'New chat', workspaceId); records.push(s); return s; },
  setSessionOptions: async (id: string, options: any) => { calls.push({ method: 'options', id, options }); const s = records.find(s => s.id === id); Object.assign(s, options); return { ...s }; },
  listSessionSummaries: async () => records.map(summarizeSession), listTerminals: async () => [],
  getSession: async (id: string) => records.find(s => s.id === id), listModels: async () => models,
  getUsageSummary: async () => usageFixture(), pendingInput: async () => pendingFixture, runningSessions: async () => [],
  listTasks: async () => [], listShells: async () => [], listChanges: async () => [], listFiles: async () => [],
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }), getGitStatus: async () => ({ repo: false }),
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'win32' }), getUpdateInfo: async () => null,
  listTools: async () => [{ name: 'read_file', description: 'Read a file' }, { name: 'bash', description: 'Run a command' }], getMcpStatus: async () => [], listSkills: async () => [],
  updateSettings: async (patch: any) => ({ ...useStore.getState().settings, ...patch }),
  // opts.expired: the Claude subscription's sign-in has expired.
  getLimitsProblem: async (key: string) => (expiredFixture && key === 'claude' ? { kind: 'auth_expired', at: Date.now() } : null),
  getLimits: async () => null,
  getSettings: async () => ({ ...useStore.getState().settings, workspaces: connectedFolders }),
  pickFolder: async () => { calls.push({ method: 'pickFolder' }); return nextFolder; },
  addWorkspaceByPath: async (path: string) => {
    calls.push({ method: 'addFolder', path });
    if (!connectedFolders.some((f) => f.path === path)) connectedFolders = [...connectedFolders, { id: 'ws-added', name: 'additional', path, addedAt: at }];
    return connectedFolders;
  },
  removeWorkspace: async (id: string) => {
    calls.push({ method: 'removeFolder', id });
    if (id === blockedFolder) throw new Error('Wait for chats using this folder to finish before revoking access.');
    connectedFolders = connectedFolders.filter((f) => f.id !== id);
    return connectedFolders;
  },
  // A folder's listing, for the Files view's trees and a Files window.
  listDir: async (dir: string) => ['src', 'public', 'package.json', 'README.md', 'vite.config.ts'].map((name) => ({ name, path: `${dir}/${name}`, dir: !name.includes('.') })),
  // A file opened from the Files view (the sidebar file browser).
  readFile: async (file: string) => ({ path: file, content: file.endsWith('.md') ? '# Shop\n\nThe storefront and its admin.\n\n## Run it\n\n    npm install\n    npm run dev\n' : '{\n  "name": "shop",\n  "private": true\n}\n', binary: false, truncated: false, size: 96 }),
  listComments: async () => [],
};
Object.assign(window, { nekko: new Proxy(bridge, { get(target, key: string) { if (key in target) return target[key]; if (key.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

function StatusGallery() {
  const now = Date.now();
  const base = { streaming: false, status: '', elapsed: 0, tps: 0, out: 1300, last: { out: 1300, tps: 0, secs: 61 }, now };
  return <div style={{ padding: 24, width: 520 }} className="space-y-6 bg-paper">
    <ReplyStatus {...base} nextWakeAt={now + 13 * 60_000} />
    <ReplyStatus {...base} done="Done" />
  </div>;
}

/** The Spooky corner mascot (with its hat) and the nav rail's Agents cat, large enough to inspect. */
function MascotGallery() {
  return <div style={{ padding: 24, display: 'flex', gap: 48, alignItems: 'flex-end' }} className="bg-paper" data-mascot-gallery>
    <div data-gallery="hat"><NekkoAvatar size={192} stationary quiet hat="wizard" /></div>
    <div data-gallery="nav" style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
      <span className="nav-item active" style={{ display: 'grid', placeItems: 'center', width: 44, height: 44 }}><NekkoAvatar size={22} stationary eyes={false} /></span>
      <NekkoAvatar size={132} stationary eyes={false} />
    </div>
    <Mascot mood="idle" enabled hat="wizard" />
  </div>;
}

function Fixture() {
  const [epoch, setEpoch] = useState(0);
  const [route, setRoute] = useState('command');
  // opts: empty wall, show the dock (Budget only), theme preset.
  // opts.question: beta waits on a question. opts.many: enough grouped chats to
  // overflow the panel. opts.resumable: alpha ends on an assistant reply with work.
  // opts.plan: alpha carries an agent plan; opts.expired: the dock shows Utilization with an expired sign-in.
  // opts.dockAll: a right-side dock with four panels to reorder.
  // opts.folders: three connected folders, one a cloned repository (#2824).
  const reset = (opts: { empty?: boolean; dock?: boolean; dockAll?: boolean; preset?: string; question?: boolean; many?: boolean; plan?: boolean; planOpen?: boolean; expired?: boolean; focus?: boolean; folders?: boolean; queued?: boolean } = {}) => {
    expiredFixture = !!opts.expired;
    records = [makeSession('alpha', 'Fix wall and composer styling', opts.many ? 'ws-a' : undefined), makeSession('beta', 'Analyze post-merge perf trace', opts.many ? 'ws-a' : undefined), makeSession('outside', 'Chat not on the wall')];
    if (opts.many) for (let i = 0; i < 18; i++) records.push(makeSession(`extra-${i}`, `Grouped chat ${i + 1}`, i % 2 ? 'ws-a' : 'ws-b'));
    pendingFixture = opts.question ? { beta: { sessionId: 'beta', question: { callId: 'ask1', askedAt: Date.now(), questions: [{ id: 'q1', header: 'Branch', question: 'Which branch should I use?', options: [{ label: 'main' }, { label: 'dev' }] }] } } } : {};
    // opts.queued: two follow-ups waiting in the first window's composer.
    if (opts.queued) records[0].queue = ['Also update the docs page', 'Then run the wall tests'];
    if (opts.plan) records[0].agentPlan = [{ id: 's1', title: 'Restore the needs-you ring', status: 'done' }, { id: 's2', title: 'Pin the question at the top of the window', status: 'active' }, { id: 's3', title: 'Floating plan toggle', status: 'pending' }];
    calls.length = 0;
    localStorage.clear();
    const root = opts.empty ? null : { id: 'split', dir: 'row', sizes: [0.5, 0.5], children: [{ id: 'pane-alpha', kind: 'chat', refId: 'alpha' }, { id: 'pane-beta', kind: 'chat', refId: 'beta' }] };
    const dock = opts.dockAll ? { ...DEFAULT_WALL_STATE.dock, show: true, side: 'right', monitorOrder: ['vitals', 'hardware', 'budget', 'utilization', 'automations'], panels: { vitals: true, automations: false, utilization: true, budget: true, hardware: true } }
      : opts.dock || opts.expired ? { ...DEFAULT_WALL_STATE.dock, show: true, panels: { vitals: false, automations: false, utilization: !!opts.expired, budget: !opts.expired, hardware: false } } : { ...DEFAULT_WALL_STATE.dock, show: false };
    useStore.setState({ view: 'command', providers: opts.expired ? [provider, claude] : [provider], models, activeProviderId: 'fixture', sessions: records.map(summarizeSession), terminals: [], workspaces: [], activeWorkspaceId: null, activeSessionId: null, activeProjectId: null, settings: { providers: opts.expired ? [provider, claude] : [provider], workspaceFolders: [], workspaces: opts.folders ? [{ id: 'ws-shop', name: 'shop', path: 'C:/fixture/shop', repo: { provider: 'github', fullName: 'acme/shop' } }, { id: 'ws-docs', name: 'docs', path: 'C:/fixture/docs' }, { id: 'ws-notes', name: 'notes', path: 'C:/fixture/notes' }] : opts.many ? [{ id: 'ws-a', name: 'nekko-agent', path: 'C:/fixture/a' }, { id: 'ws-b', name: 'mynichi', path: 'C:/fixture/b' }] : [], theme: 'dark', themePreset: opts.preset, experimental: {}, agent: {}, ui: {}, commandWall: { ...DEFAULT_WALL_STATE, zonesIntro: true, root, hero: opts.empty ? null : 'alpha', autoAdd: false, watermark: Date.now(), dock, ...(opts.focus ? { layout: { ...DEFAULT_WALL_STATE.layout, mode: 'focus' } } : {}) } }, activeSkillsBySession: {}, prsBySession: {}, installedSkillDefs: [], contextPanelOpen: false, planRailOpen: !!opts.planOpen } as any);
    connectedFolders = useStore.getState().settings?.workspaces ?? [];
    nextFolder = blockedFolder = null;
    records.forEach(putCachedSession); setRoute('command'); setEpoch(e => e + 1);
  };
  Object.assign(window, { integration: { reset, calls, route: setRoute, state: () => useStore.getState(), records: () => records, setFolderPicker: (path: string | null) => { nextFolder = path; }, blockFolder: (id: string | null) => { blockedFolder = id; } } });
  React.useEffect(reset, []);
  return <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }} className="bg-paper" key={epoch}>
    <UpdateProvider><TitleBar /></UpdateProvider>
    <main style={{ flex: 1, minHeight: 0 }}>{route === 'command' ? <CommandCenterView /> : route === 'mascot' ? <MascotGallery /> : <StatusGallery />}</main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
