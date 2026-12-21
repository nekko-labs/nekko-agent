// "Like this feature?" under a Next up tab, and Connectors > Don't see yours?,
// with synthetic data only (no host or user data). The sandbox picks a scene
// through localStorage 'fixture.scene' before each load.
// NEKKO_FIXTURE=feature-feedback-fixture.tsx NEKKO_SANDBOX=feature-feedback-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
window.addEventListener('error', event => console.error(event.error?.stack || event.message));
const noop = () => () => {};
const now = Date.now();
const hour = 3_600_000;
(window as any).nekko = new Proxy({
  onAgentEvent: noop, runningSessions: async () => [], pendingInput: async () => ({}),
  fetchConnector: async () => [], getUsageSummary: async () => null, listTasks: async () => [],
  getSettings: async () => ({ connectors: [], messaging: {} }), getMessagingStatus: async () => ({}),
  feedbackSend: async () => { await new Promise((r) => setTimeout(r, 300)); return { ok: true }; },
  updateSettings: async (patch: object) => ({ ...(window as any).fixtureSettings, ...patch }),
}, { get(target, key: string) { return key in target ? target[key as keyof typeof target] : key.startsWith('on') ? noop : key.startsWith('list') ? async () => [] : async () => null; } });
const scene = JSON.parse(localStorage.getItem('fixture.scene') ?? '{}') as { view?: 'panel' | 'connectors'; reports?: boolean };
localStorage.removeItem('nekko.featureFeedback.v1');
localStorage.removeItem('nekko.featureFeedback.sent.v1');
localStorage.setItem('nekko.connectorsIntroSeen', '1');
localStorage.setItem('nekko.nextUp.notebook.v1', JSON.stringify({
  todos: [
    { id: 't1', text: 'Reply to the design review thread', done: false, createdAt: now - 3 * hour },
    { id: 't2', text: 'Book the January planning day', done: false, createdAt: now - 2 * hour },
    { id: 't3', text: 'Renew the code signing certificate', done: true, createdAt: now - 26 * hour, doneAt: now - hour },
  ],
  notes: [],
}));

Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/store')]).then(async ([React, { createRoot }, { useStore }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  const settings = { workspaces: [], providers: [], showTips: false, agentActivityAnimation: false, theme: 'dark', themePreset: 'x-plum-dark', userName: 'Sam Rivera', userEmail: 'sam@example.com', connectors: [], telemetry: { enabled: scene.reports === true } };
  (window as any).fixtureSettings = settings;
  useStore.setState({ sessions: [], sessionsLoaded: true, workspaces: [], terminals: [], computers: [], settings, refreshSessions: async () => {}, refreshTerminals: async () => {} } as any);
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.dataset.preset = 'x-plum-dark';
  let page: React.ReactElement;
  if (scene.view === 'connectors') {
    const { ConnectorsView } = await import('../src/renderer/views/ConnectorsView');
    page = <div data-wall-toolbar style={{ height: '100%' }}><ConnectorsView /></div>;
  } else {
    const { NextUpPanel } = await import('../src/renderer/components/NextUpPanel');
    function Panel() {
      const [prefs, setPrefs] = React.useState<any>({ show: true, side: 'right', tab: 'todos' });
      return <div className="flex h-full min-h-0 flex-col" style={{ padding: '8px 12px 12px' }} data-wall-toolbar>
        <div className="next-up-host" data-next-up-side="right">
          <NextUpPanel prefs={prefs} setPrefs={(u: any) => setPrefs(u)} pending={{}} sessions={[]} running={new Set()} onOpenChat={() => {}} onHandToAgent={() => {}} />
          <div className="wall-workspace"><div style={{ flex: 1, display: 'grid', placeItems: 'center', borderRadius: 12, background: 'var(--surface)', color: 'var(--ink-faint)' }}>Agent windows</div></div>
        </div>
      </div>;
    }
    page = <Panel />;
  }
  createRoot(document.getElementById('root')!).render(<main style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--paper)', color: 'var(--ink)' }}>{page}</main>);
});
