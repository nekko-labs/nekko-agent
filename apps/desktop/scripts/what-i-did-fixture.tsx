// Next up's What I did tab and Automations > System automations, with
// synthetic data only (no host or user data). The sandbox picks a scene
// through localStorage 'fixture.scene' before each load.
// NEKKO_FIXTURE=what-i-did-fixture.tsx NEKKO_SANDBOX=what-i-did-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
window.addEventListener('error', event => console.error(event.error?.stack || event.message));
const noop = () => () => {};
const now = Date.now();
const min = 60_000, hour = 60 * min, day = 24 * hour;
const summary = `Mostly release work: the 0.9 notes are drafted, and the billing migration plan is waiting on one decision from you.

### You
- Drafted the release notes for 0.9 ([#5120](https://example.com/pull/5120))
- Decided to keep the legacy Stripe price IDs for existing customers
- Fixed the icon sizes in the sidebar

### Agents for you
- Billing migration wrote the plan and opened 2 PRs, with 3 sub-agents
- Inbox triage flagged 3 emails that need you

### Carried over
- iPhone parity pass stopped partway, 3 steps left
- Docs refresh failed on a rate limit`;
const prompt = 'Write a short summary of what I did in the last 24 hours, from the activity listed below.';
const task = (id: string, title: string, every: number, extra: Record<string, unknown> = {}) => ({
  id, title, kind: 'recurring', prompt, intervalMs: every, digestMs: every, status: 'active', createdAt: now - 3 * day, runCount: 3, ...extra,
});
const tasks = [
  task('t-day', 'What I did today', day, { system: 'whatIDid.day', lastRunAt: now - 2 * hour, nextRunAt: now + 22 * hour, lastSessionId: 's-day' }),
  task('t-week', 'What I did this week', 7 * day, { system: 'whatIDid.week', lastRunAt: now - 6 * day, nextRunAt: now - 10 * min, waitingSince: now - 10 * min, lastSessionId: 's-week' }),
  task('t-mine', 'Nightly dependency report', day, { lastRunAt: now - 9 * hour, nextRunAt: now + 15 * hour }),
];
(window as any).nekko = new Proxy({
  onAgentEvent: noop, runningSessions: async () => [], pendingInput: async () => ({}),
  fetchConnector: async () => [],
  getUsageSummary: async () => null,
  listTasks: async () => tasks,
  listWorkflows: async () => ({ workflows: [], runs: [] }),
  getSession: async (id: string) => ({ id, messages: [
    { id: 'u', role: 'user', content: prompt, createdAt: now - 2 * hour },
    { id: 'a', role: 'assistant', content: summary, createdAt: now - 2 * hour + 40_000 },
  ] }),
}, { get(target, key: string) { return key in target ? target[key as keyof typeof target] : key.startsWith('on') ? noop : key.startsWith('list') ? async () => [] : async () => null; } });
const scene = JSON.parse(localStorage.getItem('fixture.scene') ?? '{}') as { view?: 'panel' | 'automations'; tab?: string };

Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/store')]).then(async ([React, { createRoot }, { useStore }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  const settings = { workspaces: [], providers: [], showTips: false, agentActivityAnimation: false, theme: 'dark', themePreset: 'x-plum-dark', userName: 'Sam Rivera', connectors: [] };
  useStore.setState({ sessions: [], sessionsLoaded: true, workspaces: [], terminals: [], computers: [], settings, systemAutomationsFocus: true, refreshSessions: async () => {}, refreshTerminals: async () => {} } as any);
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.dataset.preset = 'x-plum-dark';
  let page: React.ReactElement;
  if (scene.view === 'automations') {
    const { WorkflowsView } = await import('../src/renderer/views/WorkflowsView');
    page = <div data-wall-toolbar style={{ height: '100%' }}><WorkflowsView /></div>;
  } else {
    const { NextUpPanel } = await import('../src/renderer/components/NextUpPanel');
    function Panel() {
      const [prefs, setPrefs] = React.useState<any>({ show: true, side: 'right', tab: scene.tab ?? 'did' });
      return <div className="flex h-full min-h-0 flex-col" style={{ padding: '8px 12px 12px' }} data-wall-toolbar>
        <div className="next-up-host" data-next-up-side="right">
          <NextUpPanel prefs={prefs} setPrefs={(u: any) => setPrefs(u)} pending={{}} sessions={[]} running={new Set()} onOpenChat={() => {}} onHandToAgent={() => {} onReviewUnfinished={() => {}}} />
          <div className="wall-workspace"><div style={{ flex: 1, display: 'grid', placeItems: 'center', borderRadius: 12, background: 'var(--surface)', color: 'var(--ink-faint)' }}>Agent windows</div></div>
        </div>
      </div>;
    }
    page = <Panel />;
  }
  createRoot(document.getElementById('root')!).render(<main style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--paper)', color: 'var(--ink)' }}>{page}</main>);
});
