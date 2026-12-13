// Git panel evidence (#4240): the Git page, its connect step, and the Git monitor in the
// real Monitors dock, from synthetic data. No credentials, no network, no user data.
// NEKKO_LAYOUT_FIXTURE=git-panel-fixture.tsx NEKKO_LAYOUT_SANDBOX=git-panel-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
const NOW = Date.now();
const pr = (over: Record<string, unknown>) => {
  const out: any = {
    provider: 'github', url: 'https://github.com/nekko-labs/hypergate/pull/312', org: 'nekko-labs', repo: 'nekko-labs/hypergate', number: 312,
    title: 'Vault: per-profile credential rotation', head: 'vault/rotate', base: 'main', draft: false, ci: 'passing',
    checks: { passed: 12, failed: 0, running: 0, total: 12 }, review: 'approved', comments: 3, unresolved: 0, mergeable: 'clean',
    canAdminMerge: false, canMerge: true, canAutoMerge: true, autoMerge: false, methods: ['squash', 'merge', 'rebase'], defaultMethod: 'squash', updatedAt: NOW - 3_600_000, ...over,
  };
  out.id = `${out.provider}:${out.url}`;
  return out;
};
const PRS = [
  pr({ url: 'https://github.com/nekko-labs/nekko-agent/pull/4181', repo: 'nekko-labs/nekko-agent', number: 4181, title: 'Daemon: stream tool output in chunks', ci: 'failing', checks: { passed: 11, failed: 1, running: 0, total: 12 }, review: 'changesRequested', unresolved: 1, updatedAt: NOW - 7_200_000 }),
  pr({ url: 'https://github.com/nekko-labs/hypergate/pull/309', number: 309, title: 'Desktop: tray badge for pending requests', unresolved: 1, review: 'none', updatedAt: NOW - 3_000_000 }),
  pr({ canMerge: false }),
  pr({ provider: 'gitlab', url: 'https://gitlab.com/acme/platform/-/merge_requests/142', org: 'acme', repo: 'acme/platform', number: 142, title: 'Bump runner image to 24.04', review: 'none', methods: ['squash', 'merge'], defaultMethod: 'merge', updatedAt: NOW - 5_000_000 }),
  pr({ url: 'https://github.com/nekko-labs/nekko-agent/pull/4188', repo: 'nekko-labs/nekko-agent', number: 4188, title: 'Git panel: open PRs across repos', ci: 'running', checks: { passed: 7, failed: 0, running: 5, total: 12 }, review: 'none', mergeable: 'unknown', updatedAt: NOW - 600_000 }),
  pr({ url: 'https://github.com/nekko-labs/vaizer/pull/88', repo: 'nekko-labs/vaizer', number: 88, title: 'Skills catalog: cache upstream READMEs', review: 'required', canAdminMerge: true, mergeable: 'blocked', updatedAt: NOW - 9_000_000 }),
  pr({ url: 'https://github.com/nekko-labs/getsu/pull/57', repo: 'nekko-labs/getsu', number: 57, title: 'Moon phases in the week strip', draft: true, ci: 'none', checks: undefined, review: 'none', updatedAt: NOW - 90_000_000 }),
  // Several more orgs with work waiting on you, as a busy account has (#4850): the dock
  // monitor must stay short and lead with PRs, not a switch per org.
  ...(['studio-kit', 'orbit', 'paperplane', 'lumen', 'fieldnotes'] as const).flatMap((org, i) => [
    pr({ url: `https://github.com/${org}/app/pull/${40 + i}`, org, repo: `${org}/app`, number: 40 + i, title: ['Profiles: the daemon owns profile switching', 'Security: an incident banner for leaked keys', 'Profiles: callers bound to one profile', 'Search: rank recent chats first', 'Docs: the install page for Linux'][i], ci: 'failing', checks: { passed: 9, failed: i % 2 + 1, running: 0, total: 11 }, review: 'none', updatedAt: NOW - 1_000_000 * (i + 1) }),
    pr({ url: `https://github.com/${org}/site/pull/${70 + i}`, org, repo: `${org}/site`, number: 70 + i, title: `Landing: refresh the ${['hero', 'pricing', 'footer', 'blog', 'changelog'][i]} copy`, ci: 'running', checks: { passed: 3, failed: 0, running: 4, total: 7 }, review: 'required', updatedAt: NOW - 2_000_000 * (i + 1) }),
  ]),
];
const remoteWt = (computerId: string, name: string, state: string, total: number, idle: number) => ({ computerId, name, state, total, idle });
const repo = (name: string, path: string, over: Record<string, unknown>) => ({ repo: name, path, provider: 'github', state: 'done', branches: { local: 0, remote: 0 }, worktrees: { local: 0, remote: [] }, candidates: [], kept: [], ...over });
const item = (kind: string, repoPath: string, name: string, reason: string) => ({ id: `${kind}:${repoPath}:${name}`, kind, repoPath, name, reason, sha: 'a3f9c1e', safe: reason !== 'stale' });
const many = (n: number, kind: string, p: string, reason: string, prefix: string) => Array.from({ length: n }, (_, i) => item(kind, p, `${prefix}-${i + 1}`, reason));
const HYGIENE = {
  running: true, checkedAt: NOW - 120_000, repos: [
    repo('nekko-labs/nekko-agent', '/code/nekko-agent', {
      branches: { local: 31, remote: 212 },
      worktrees: { local: 14, remote: [remoteWt('mac-1', 'MacBook Pro', 'online', 5, 2), remoteWt('cloud-1', 'Cloud (fly.io)', 'online', 2, 2)] },
      candidates: [...many(14, 'remoteBranch', '/code/nekko-agent', 'merged', 'ui/old'), ...many(8, 'localBranch', '/code/nekko-agent', 'gone', 'fix/gone'), ...many(4, 'localBranch', '/code/nekko-agent', 'stale', 'spike'), ...many(6, 'worktree', '/code/nekko-agent', 'idle', '.worktrees/done')],
      kept: [{ kind: 'worktree', repoPath: '/code/nekko-agent', name: '.worktrees/git-panel', reason: 'uncommitted changes' }],
    }),
    repo('nekko-labs/hypergate', '/code/hypergate', { branches: { local: 6, remote: 24 }, worktrees: { local: 3, remote: [remoteWt('mac-1', 'MacBook Pro', 'online', 1, 0)] }, candidates: many(4, 'remoteBranch', '/code/hypergate', 'merged', 'vault/old') }),
    repo('nekko-labs/vaizer', '/code/vaizer', { branches: { local: 3, remote: 9 }, worktrees: { local: 1, remote: [remoteWt('cloud-1', 'Cloud (fly.io)', 'offline', 0, 0)] }, candidates: many(2, 'localBranch', '/code/vaizer', 'merged', 'skills/old') }),
    repo('nekko-labs/getsu', '/code/getsu', { branches: { local: 2, remote: 6 }, worktrees: { local: 0, remote: [] } }),
    repo('acme/platform', '/code/platform', { provider: 'gitlab', state: 'checking' }),
    repo('acme/infra', '/code/infra', { provider: 'gitlab', state: 'error', error: "token can't list branches" }),
  ],
};
const THREADS = (url: string) => ({ url, threads: [
  { id: 't1', kind: 'review', path: 'crates/nekkod/src/tool.rs', line: 214, diffHunk: '@@ -210,6 +210,6 @@\n-    let buf = read_all(&mut out)?;\n+    let buf = out.chunks(64 * 1024);', resolved: false, canResolve: true, comments: [
    { id: 'c1', author: 'mika', body: 'Chunks can split a UTF-8 char. Decode on the boundary, not per chunk?', createdAt: NOW - 7_000_000, mine: false },
    { id: 'c2', author: 'philip', body: 'Good catch, fixing.', createdAt: NOW - 3_500_000, mine: true },
  ] },
  { id: 'conv', kind: 'conversation', resolved: false, canResolve: false, comments: [] },
  { id: 't2', kind: 'review', path: 'crates/nekkod/src/tool.rs', line: 90, resolved: true, canResolve: true, comments: [{ id: 'c3', author: 'mika', body: 'Nit: name.', createdAt: NOW - 9_000_000, mine: false }] },
] });

// The PR with failing checks.
const FAILING_PR_URL = 'https://github.com/nekko-labs/nekko-agent/pull/4181';
const PR_CHECKS = {
  url: FAILING_PR_URL,
  checks: 'failing',
  items: [
    { name: 'CI / Windows tests', state: 'fail', workflow: 'CI', link: 'https://github.com/nekko-labs/nekko-agent/actions/runs/999', description: 'exit code 1' },
    { name: 'CI / macOS UI tests', state: 'fail', workflow: 'CI', link: 'https://github.com/nekko-labs/nekko-agent/actions/runs/1000', description: 'timeout' },
    { name: 'CI / Linux daemon tests', state: 'pass', workflow: 'CI', link: 'https://github.com/nekko-labs/nekko-agent/actions/runs/1001' },
  ],
  source: 'gh',
};

const state: any = { connected: true, hypergate: false };
// Paired with Hypergate, which allows Nekko Agent no GitHub credential yet (the daemon's gh_route::NO_GRANT).
const NO_GRANT = 'Hypergate has not allowed Nekko Agent a GitHub credential. In Hypergate, open Agents, choose Nekko Agent and allow a GitHub credential.';
(window as any).__git = state;
(window as any).__sendLog = [];
(window as any).nekko = new Proxy(
  {
    gitPanelPrs: () => Promise.resolve(state.connected
      ? { providers: [{ kind: 'github', connected: true, via: 'gh', account: 'nekko' }, { kind: 'gitlab', connected: true, via: 'connector' }], prs: PRS, errors: [], checkedAt: NOW - 40_000 }
      : { providers: [{ kind: 'github', connected: false }, { kind: 'gitlab', connected: false }], prs: [], errors: state.hypergate ? [{ provider: 'github', message: NO_GRANT }] : [], checkedAt: NOW }),
    gitPanelHygiene: () => Promise.resolve(HYGIENE),
    gitPanelThreads: (url: string) => Promise.resolve(THREADS(url)),
    getPrChecks: (_url: string) => Promise.resolve(PR_CHECKS),
    runningSessions: () => Promise.resolve([]),
    createSession: (_wsId: string | undefined) => Promise.resolve({ id: 'fixture-new-session', title: 'New chat' }),
    queuePrompt: (_id: string, text: string) => { (window as any).__sendLog.push({ kind: 'queue', text }); return Promise.resolve(); },
    listConnectors: () => Promise.resolve([]),
    getSettings: () => Promise.resolve({}),
  },
  { get: (t: any, k: string) => (k in t ? t[k] : typeof k === 'string' && k.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) },
);
import('@fontsource-variable/geist');
import('@fontsource-variable/geist-mono');
import('../src/renderer/styles.css');
Promise.all([
  import('react'),
  import('react-dom/client'),
  import('../src/renderer/views/GitView'),
  import('../src/renderer/components/MonitorsDock'),
  import('../src/renderer/commandWall'),
  import('../src/renderer/components/git/gitPanelStore'),
  import('../src/renderer/store'),
]).then(([React, { createRoot }, { GitView }, { MonitorsDock }, { DEFAULT_WALL_STATE }, store, { useStore }]) => {
  const h = React.createElement;
  // Seed a session that "owns" the failing PR, so sendToAgent can find an owner.
  const fixtureSession = {
    id: 'fixture-session-1', title: 'Fix daemon streaming', providerId: 'local', modelId: 'llama',
    workspaceId: 'ws1', createdAt: NOW - 10_000_000, updatedAt: NOW - 3_600_000,
    messageCount: 4, exchangeCount: 2, transcriptTokens: 800, stalled: false, recentTurns: [], imageCount: 0,
    prUrls: [FAILING_PR_URL], gitWorktrees: {},
  };
  useStore.setState({
    sessions: [fixtureSession] as any,
    settingsLoaded: true,
    settings: { providers: [], guardrails: [], workspaces: [{ id: 'ws1', name: 'nekko-agent', repo: { fullName: 'nekko-labs/nekko-agent' } }], connectors: [], monitors: { cpu: true, memory: true, gpu: true, vram: true } },
    seedComposer: (_id: string, text: string) => { (window as any).__sendLog.push({ kind: 'seed', text }); },
    showNewChat: () => {},
    refreshSessions: () => Promise.resolve(),
  } as any);
  const root = createRoot(document.getElementById('root')!);
  const dockState = { ...DEFAULT_WALL_STATE, dock: { ...DEFAULT_WALL_STATE.dock, side: 'right', show: true, simpleShow: true, monitors: { running: false, hardware: false, utilization: false, budget: false, git: true }, minimized: { running: false, hardware: false, utilization: false, budget: false, git: false } } };
  const Dock = () => {
    const [s, setS] = React.useState<any>(dockState);
    return h('div', { style: { display: 'flex', justifyContent: 'flex-end', height: '100vh', background: 'var(--paper)' } },
      h('div', { 'data-shot': 'dock', style: { display: 'flex', height: '100%', width: 408 } },
        h(MonitorsDock as any, { state: s, setState: (u: any) => setS(u), tasks: [], running: new Set(), now: NOW, sessions: [], usage: null, providers: [], onOpenChat: () => {}, onOpenModels: () => {} })));
  };
  let mounts = 0;
  (window as any).__show = (what: 'page' | 'empty' | 'hypergate' | 'dock') => {
    state.connected = what !== 'empty' && what !== 'hypergate';
    state.hypergate = what === 'hypergate';
    const s = useStore.getState().settings as any;
    useStore.setState({ settings: { ...s, mcpServers: state.hypergate ? [{ id: 'hypergate', name: 'Hypergate', command: '', args: [], enabled: true }] : [] } } as any);
    store.resetGitPanel();
    // A new key each time: a fresh mount reads the list again, as opening the page does.
    const key = ++mounts;
    root.render(what === 'dock' ? h(Dock, { key }) : h('div', { key, style: { height: '100vh', display: 'flex', background: 'var(--paper)' } }, h(GitView)));
  };
  (window as any).__show('page');
});
