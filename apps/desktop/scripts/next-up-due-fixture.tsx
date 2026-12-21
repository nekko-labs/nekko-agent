// Next up's tickets with due dates and write-back, with synthetic data only (no
// host or user data). The sandbox picks a scene through localStorage
// 'fixture.scene' before each load.
// NEKKO_FIXTURE=next-up-due-fixture.tsx NEKKO_SANDBOX=next-up-due-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
window.addEventListener('error', event => console.error(event.error?.stack || event.message));
const noop = () => () => {};
const now = Date.now();
const min = 60_000, hour = 60 * min;
const day = (offset: number) => { const d = new Date(now + offset * 24 * hour); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const tickets: Record<string, Array<{ id: string; title: string; subtitle: string; url: string; due?: string; status?: string }>> = {
  linear: [
    { id: 'L2', title: 'NEK-497 Onboarding checklist copy', subtitle: 'Linear issue · Todo', url: 'https://example.com/NEK-497', due: day(3), status: 'Todo' },
    { id: 'L1', title: 'NEK-482 Fleet page empty state', subtitle: 'Linear issue · In Progress', url: 'https://example.com/NEK-482', due: day(0), status: 'In Progress' },
    { id: 'L3', title: 'NEK-510 Tidy the settings search', subtitle: 'Linear issue · Backlog', url: 'https://example.com/NEK-510', status: 'Backlog' },
  ],
  todoist: [
    { id: 'T1', title: 'Renew passport', subtitle: 'Todoist task · Personal', url: 'https://example.com/T1', due: day(1) },
    { id: 'T2', title: 'Pick up the dry cleaning', subtitle: 'Todoist task · Errands', url: 'https://example.com/T2' },
  ],
  gdocs: [
    { id: 'D1', title: 'Q1 planning notes', subtitle: 'Google Doc · edited ' + day(0), url: 'https://example.com/D1' },
    { id: 'D2', title: 'Pricing page draft', subtitle: 'Google Doc · edited ' + day(-2), url: 'https://example.com/D2' },
  ],
  applereminders: [
    { id: 'x-apple-reminder://R1', title: 'Water the plants', subtitle: 'Reminder · Home', url: 'x-apple-reminder://R1', due: day(0) },
    { id: 'x-apple-reminder://R2', title: 'Call the dentist', subtitle: 'Reminder · Personal' },
  ],
  applenotes: [
    { id: 'N1', title: 'Gift ideas', subtitle: 'Apple Note · edited ' + day(-1) },
    { id: 'N2', title: 'Conference talk outline', subtitle: 'Apple Note · edited ' + day(-4) },
  ],
  floop: [{ id: '212', title: '#212 Pricing page copy review', subtitle: 'Floop task · to do · Website', url: 'https://example.com/212', due: day(-1), status: 'to do' }],
};
const notebookListeners: Array<(b: unknown) => void> = [];
let engineBook: any = null;
(window as any).nekko = new Proxy({
  onAgentEvent: noop, runningSessions: async () => [], pendingInput: async () => ({}),
  fetchConnector: async (kind: string) => tickets[kind] ?? [],
  assignedTasks: async (kind: string) => ({ me: kind === 'floop' ? ['Sam'] : kind === 'linear' ? ['sam.rivera'] : [], items: tickets[kind] ?? [] }),
  listConnectors: async () => ['linear', 'floop', 'todoist', 'gdocs', 'applenotes', 'applereminders'].map((kind) => ({ kind, connected: true })),
  updateTicket: async () => { await new Promise((r) => setTimeout(r, 200)); return { ok: true }; },
  getUsageSummary: async () => null,
  // The engine's notebook (#5366): seeded from the to-dos below, changed by a "phone" in the sync scene.
  todos: async () => engineBook,
  saveTodos: async (book: unknown) => ({ book }),
  onTodosUpdated: (cb: (b: unknown) => void) => { notebookListeners.push(cb); return () => {}; },
  writeBrief: async () => 'Billing migration needs your call on the old Stripe prices, and Release notes for 0.9 wants to push. The iPhone parity pass and the docs refresh both stopped, and three tickets are yours, starting with the Fleet page empty state.',
}, { get(target, key: string) { return key in target ? target[key as keyof typeof target] : key.startsWith('on') ? noop : key.startsWith('list') ? async () => [] : async () => null; } });
const scene = JSON.parse(localStorage.getItem('fixture.scene') ?? '{}') as { nextUp?: Record<string, unknown>; monitors?: boolean; mac?: boolean; phone?: boolean; syncKinds?: boolean };
// A Mac's desktop shell, as far as the Mac-only connectors ask.
if (scene.mac) (window as any).nekkoChrome = { platform: 'darwin', titleBarHeight: 0, setTitleBarOverlay: () => {}, onPageReloading: () => {}, serviceControl: async () => ({}) };
const seeded = {
  todos: [
    { id: 't1', text: 'Reply to the design review thread', done: false, createdAt: now - 3 * hour },
    { id: 't2', text: 'Book the January planning day', done: false, createdAt: now - 2 * hour },
    { id: 't3', text: 'Renew the code signing certificate', done: true, createdAt: now - 26 * hour, doneAt: now - hour },
  ],
  notes: [
    { id: 'n1', text: 'Release 0.9 cut is Monday. Windows installer sign-off still open.', createdAt: now - 5 * hour, updatedAt: now - 40 * min },
    { id: 'n2', text: 'Ask the billing agent to keep legacy price IDs for existing customers.', createdAt: now - 26 * hour, updatedAt: now - 26 * hour },
  ],
};
engineBook = { ...seeded, imported: true, rev: 1 };
localStorage.setItem('nekko.nextUp.notebook.v1', JSON.stringify(seeded));
// A paired phone adds a to-do and ticks one off; the engine announces it.
if (scene.phone) setTimeout(() => {
  engineBook = { ...seeded, imported: true, rev: 2, todos: [...seeded.todos.map((t) => t.id === 't2' ? { ...t, done: true, doneAt: now } : t), { id: 't4', text: 'Pick up the conference badge (added on the phone)', done: false, createdAt: now }] };
  for (const cb of notebookListeners) cb(engineBook);
}, 400);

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
    connectors: [{ kind: 'linear', connected: true }, { kind: 'floop', connected: true }, { kind: 'todoist', connected: true }],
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
  if (scene.syncKinds) {
    const { SyncKinds } = await import('../src/renderer/components/cloud/SyncSettings');
    const status = { signedIn: true, sync: { enabled: true, kinds: { chats: true, reusable: true, prefs: true } }, account: { features: {} } };
    createRoot(document.getElementById('root')!).render(<main data-wall-toolbar style={{ height: '100vh', padding: 24, background: 'var(--paper)', color: 'var(--ink)' }}><div data-sync-shot style={{ width: 640 }}><SyncKinds status={status as any} busy={false} act={async () => {}} /></div></main>);
    return;
  }
  createRoot(document.getElementById('root')!).render(<main style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--paper)', color: 'var(--ink)' }}><Page /></main>);
});
