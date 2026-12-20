// The Agents page's toolbar and wall area with synthetic data only (no host or
// user data): the Panels toggles beside View, the Monitors dock and, where the
// revision has it, the Next up panel. The sandbox picks a scene through
// localStorage 'fixture.scene' before each load.
// NEKKO_FIXTURE=next-up-panel-fixture.tsx NEKKO_SANDBOX=next-up-panel-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
window.addEventListener('error', event => console.error(event.error?.stack || event.message));
const noop = () => () => {};
const now = Date.now();
const min = 60_000, hour = 60 * min;
const tickets: Record<string, Array<{ id: string; title: string; subtitle: string; url: string }>> = {
  linear: [
    { id: 'L1', title: 'Fleet page empty state', subtitle: 'NEK-482 · In progress · due today', url: 'https://example.com/NEK-482' },
    { id: 'L2', title: 'Onboarding checklist copy', subtitle: 'NEK-497 · Todo', url: 'https://example.com/NEK-497' },
  ],
  floop: [{ id: 'F1', title: '#212 Pricing page copy review', subtitle: 'task · Open · Website', url: 'https://example.com/212' }],
};
const day = (offset: number) => { const d = new Date(now + offset * 24 * hour); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const at = (offsetDays: number, h: number, m = 0) => { const d = new Date(now + offsetDays * 24 * hour); d.setHours(h, m, 0, 0); return d.getTime(); };
// The daemon's to-dos (todos.rs) in memory, for revisions whose panel reads them from the engine.
let todoBook: any = {
  rev: 1, imported: true,
  todos: [
    { id: 't1', text: 'Reply to the design review thread', done: false, createdAt: now - 3 * hour, due: day(0) },
    { id: 't1a', text: 'Check the spacing comments', done: true, createdAt: now - 3 * hour, doneAt: now - hour, parentId: 't1' },
    { id: 't1b', text: 'Answer the icon question', done: false, createdAt: now - 3 * hour, parentId: 't1' },
    { id: 't2', text: 'Book the January planning day', done: false, createdAt: now - 2 * hour, due: day(1), remindAt: at(1, 9) },
    { id: 't4', text: 'Send the weekly fleet report', done: false, createdAt: now - 48 * hour, due: day(2), remindAt: at(2, 9, 30), repeat: { every: 'week', interval: 1 }, fromChat: 'a' },
    { id: 't3', text: 'Renew the code signing certificate', done: true, createdAt: now - 26 * hour, doneAt: now - hour },
  ],
  notes: [
    { id: 'n1', text: 'Release 0.9 cut is Monday. Windows installer sign-off still open.', createdAt: now - 5 * hour, updatedAt: now - 40 * min },
    { id: 'n2', text: 'Ask the billing agent to keep legacy price IDs for existing customers.', createdAt: now - 26 * hour, updatedAt: now - 26 * hour },
  ],
};
(window as any).nekko = new Proxy({
  todos: async () => todoBook,
  saveTodos: async (b: any) => { if (b.rev !== todoBook.rev) return { conflict: true, book: todoBook }; todoBook = { ...b, rev: b.rev + 1 }; return { book: todoBook }; },
  importTodos: async () => ({ book: todoBook }),
  onAgentEvent: noop, runningSessions: async () => [], pendingInput: async () => ({}),
  fetchConnector: async (kind: string) => tickets[kind] ?? [],
  assignedTasks: async (kind: string) => ({ me: ['Sam Rivera'], items: tickets[kind] ?? [] }),
  getUsageSummary: async () => null,
  writeBrief: async () => 'Billing migration needs your call on the old Stripe prices, and Release notes for 0.9 wants to push. The iPhone parity pass and the docs refresh both stopped, and three tickets are yours, starting with the Fleet page empty state.',
}, { get(target, key: string) { return key in target ? target[key as keyof typeof target] : key.startsWith('on') ? noop : key.startsWith('list') ? async () => [] : async () => null; } });
const scene = JSON.parse(localStorage.getItem('fixture.scene') ?? '{}') as { nextUp?: Record<string, unknown>; monitors?: boolean };
localStorage.setItem('nekko.nextUp.notebook.v1', JSON.stringify({
  todos: [
    { id: 't1', text: 'Reply to the design review thread', done: false, createdAt: now - 3 * hour },
    { id: 't2', text: 'Book the January planning day', done: false, createdAt: now - 2 * hour },
    { id: 't3', text: 'Renew the code signing certificate', done: true, createdAt: now - 26 * hour, doneAt: now - hour },
  ],
  notes: [
    { id: 'n1', text: 'Release 0.9 cut is Monday. Windows installer sign-off still open.', createdAt: now - 5 * hour, updatedAt: now - 40 * min },
    { id: 'n2', text: 'Ask the billing agent to keep legacy price IDs for existing customers.', createdAt: now - 26 * hour, updatedAt: now - 26 * hour },
  ],
}));

Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/store'), import('../src/renderer/views/CommandCenterView'), import('../src/renderer/components/MonitorsDock'), import('../src/renderer/commandWall')]).then(async ([React, { createRoot }, { useStore }, { WallToolbar }, { MonitorsDock }, { DEFAULT_WALL_STATE }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  const { NextUpPanel } = await import('../src/renderer/components/NextUpPanel');
  const chat = (id: string, title: string, ago: number, extra: Record<string, unknown> = {}) => ({
    id, title, createdAt: now - ago - hour, updatedAt: now - ago, lastReplyAt: now - ago, mode: 'agent', chatType: 'multimodal',
    providerId: 'local', modelId: 'qwen3-coder-30b', messageCount: 6, exchangeCount: 3, transcriptTokens: 4000, prUrls: [], imageCount: 0, stalled: false, ...extra,
  });
  const sessions = [
    chat('a', 'Billing migration', 42 * min),
    chat('b', 'Release notes for 0.9', 8 * min),
    chat('c', 'iPhone parity pass', 17 * hour, { stalled: true }),
    chat('d', 'Docs refresh', 2 * 24 * hour, { turnFailure: { message: 'Rate limited' } }),
    chat('e', 'Tidy the icon sizes', 3 * min),
  ];
  const pending = {
    a: { sessionId: 'a', question: { callId: 'q1', askedAt: now - 42 * min, questions: [{ id: 'q', header: 'Prices', question: 'Keep the old Stripe price IDs live for existing customers, or archive them?', options: [{ label: 'Keep them live', description: 'Existing customers stay on their current prices' }, { label: 'Archive them' }] }] } },
    b: { sessionId: 'b', approval: { call: { id: 'c1', name: 'run_command', input: {} }, reason: 'Wants to run: git push origin release/0.9', severity: 'medium', requestedAt: now - 8 * min } },
  };
  const settings = {
    workspaces: [], providers: [], showTips: false, agentActivityAnimation: false, theme: 'dark', themePreset: 'x-plum-dark', userName: 'Sam Rivera',
    connectors: [{ kind: 'linear', connected: true }, { kind: 'floop', connected: true }],
  };
  useStore.setState({ sessions, sessionsLoaded: true, workspaces: [], terminals: [], computers: [], settings, refreshSessions: async () => {}, refreshTerminals: async () => {} } as any);
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.dataset.preset = 'x-plum-dark';
  const initial = { ...DEFAULT_WALL_STATE, root: null, dock: { ...DEFAULT_WALL_STATE.dock, show: scene.monitors !== false, simpleShow: scene.monitors !== false }, ...(scene.nextUp ? { nextUp: { show: false, side: 'right', tab: 'brief', ...scene.nextUp } } : {}) };
  function Page() {
    const [wall, setWall] = React.useState<any>(initial);
    (window as any).fixtureWall = wall;
    const nextUp = wall.nextUp ?? { show: false, side: 'right', tab: 'brief' };
    const workspace = <div className="wall-workspace" data-dock-side={wall.dock.side}>
      <MonitorsDock state={wall} setState={setWall} tasks={[]} running={new Set()} now={now} sessions={sessions as any} providers={[]} usage={null} onOpenChat={() => {}} onOpenModels={() => {}} />
      <div className="wall-agent-workspace" style={{ flex: 1, minWidth: 0, display: 'grid', placeItems: 'center', borderRadius: 12, background: 'var(--surface)', color: 'var(--ink-faint)' }}>Agent windows</div>
    </div>;
    return <div className="flex h-full min-h-0 flex-col gap-2" style={{ padding: '8px 12px 12px' }}>
      {React.createElement(WallToolbar as any, { wall, setWall, waiting: 2, addOpen: false, setAddOpen: () => {}, onAdd: () => {}, tabs: false })}
      {NextUpPanel
        ? <div className="next-up-host" data-next-up-side={nextUp.side}>
            <NextUpPanel prefs={nextUp} setPrefs={(u: any) => setWall((w: any) => ({ ...w, nextUp: u(w.nextUp ?? nextUp) }))} pending={pending} sessions={sessions} running={new Set()} onOpenChat={() => {}} onHandToAgent={() => {}} />
            {workspace}
          </div>
        : workspace}
    </div>;
  }
  createRoot(document.getElementById('root')!).render(<main style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--paper)', color: 'var(--ink)' }}><Page /></main>);
});
