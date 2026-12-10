// Real Agents panel with synthetic chats only (no host or user data), set up the
// way a window that used the old Manual sort is: a chat dragged into place days
// ago, chat groups dragged into an order of their own, and the view saved on
// Manual. The newest chat has no group. Used for before/after evidence of #4556.
window.addEventListener('error', event => console.error(event.error?.stack || event.message));
const noop = () => () => {};
const writes: Array<Array<unknown>> = [];
(window as any).fixtureWrites = writes;
(window as any).nekko = new Proxy({
  onAgentEvent: noop, runningSessions: async () => [], pendingInput: async () => ({}),
  setSessionWorkspace: async (id: string, workspaceId: string) => { writes.push(['project', id, workspaceId]); },
  setSessionOptions: async (id: string, patch: object) => { writes.push(['options', id, patch]); return {}; },
  getGitStatus: async (key: string) => ({ workspaceId: key, repo: true, branch: 'main', dirtyCount: 0, ahead: 0, behind: 0 }),
}, { get(target, key: string) { return key in target ? target[key as keyof typeof target] : key.startsWith('on') ? noop : async () => null; } });
const FRONT = 'g_frontend01', API = 'g_apiteam001';
localStorage.setItem('nekko.agentPanelView', JSON.stringify({ groupBy: 'status', sortBy: 'manual', direction: 'asc', showMetadata: false }));
localStorage.setItem('nekko.wsSidebarWidth', '340');
localStorage.setItem('nekko.chatGroups', JSON.stringify([{ id: FRONT, name: 'Frontend fixes', color: 3 }, { id: API, name: 'API', color: 1 }]));
// What the old drags saved: one card dragged to the top, and API dragged above Frontend fixes.
localStorage.setItem('nekko.agentPanelOrder', JSON.stringify(['s:d6']));
localStorage.setItem('nekko.chatGroupOrder', JSON.stringify([API, FRONT]));
Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/store'), import('../src/renderer/views/WorkspacesView')]).then(async ([, { createRoot }, { useStore }, { AgentSidebar }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  const now = Date.now();
  const min = 60_000, hour = 60 * min, day = 24 * hour;
  const chat = (id: string, title: string, ago: number, extra: Record<string, unknown> = {}) => ({
    id, title, createdAt: now - ago - hour, updatedAt: now - ago, lastReplyAt: now - ago, mode: 'agent', chatType: 'multimodal', workspaceId: 'p1',
    providerId: 'local', modelId: 'qwen3-coder-30b', messageCount: 2, exchangeCount: 1, transcriptTokens: 4000, recentTurns: [], prUrls: [], imageCount: 0, stalled: false,
    ...extra,
  });
  const sessions = [
    chat('d1', 'Ship the release notes', 2 * min),
    chat('d2', 'Fix the login redirect', 9 * min, { chatGroup: FRONT }),
    chat('d3', 'Write the API docs', 4 * hour, { chatGroup: API, profileId: 'p_work' }),
    chat('d4', 'Rename the env vars', day + 3 * hour, { chatGroup: API, profileId: 'p_work' }),
    chat('d5', 'Update the button styles', 2 * day, { chatGroup: FRONT }),
    chat('d6', 'Tidy the icon sizes', 3 * day, { order: 0 }),
  ];
  const settings = {
    workspaces: [{ id: 'p1', name: 'Acme app', paths: [] }, { id: 'p2', name: 'Docs', paths: [] }],
    experimental: { profiles: true },
    profiles: [
      { id: 'p_personal', name: 'Personal', color: 0, icon: { kind: 'cat', id: 'plain' }, createdAt: 0 },
      { id: 'p_work', name: 'Work', color: 3, icon: { kind: 'cat', id: 'plain' }, createdAt: 1 },
    ],
    providers: [], showTips: false, agentActivityAnimation: false, theme: 'dark', themePreset: 'x-plum-dark',
  };
  useStore.setState({ sessions, sessionsLoaded: true, workspaces: [], terminals: [], computers: [], settings, refreshSessions: async () => {}, refreshTerminals: async () => {}, refreshSessionPrs: async () => {} } as any);
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.dataset.preset = 'x-plum-dark';
  createRoot(document.getElementById('root')!).render(
    <main style={{ height: '100vh', display: 'flex', padding: 12, background: 'var(--paper)', color: 'var(--ink)' }}>
      <AgentSidebar selectedId={null} onOpenChat={() => {}} onOpenTerminal={() => {}} onCreate={async () => {}} />
    </main>,
  );
});
