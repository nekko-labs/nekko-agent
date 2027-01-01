// Real Configurations panel, synthetic records only (no host or user data). Evidence for #5484: the Simple and Advanced switch.
window.addEventListener('error', event => console.error(event.error?.stack || event.message));
const noop = () => () => {};
const writes: Array<Array<unknown>> = [];
(window as any).fixtureWrites = writes;
let current: any = null;
(window as any).nekko = new Proxy({
  listTools: async () => [],
  setSessionOptions: async (id: string, patch: object) => { writes.push(['options', id, patch]); current = { ...current, ...patch }; return current; },
  updateSettings: async (patch: object) => { const st = (window as any).fixtureStore; const next = { ...st.getState().settings, ...patch }; st.setState({ settings: next }); return next; },
}, { get(target, key: string) { return key in target ? target[key as keyof typeof target] : key.startsWith('on') ? noop : async () => null; } });
Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/store'), import('../src/renderer/components/ModePanel'), import('@nekko-agent/shared')]).then(async ([React, { createRoot }, { useStore }, { ModePanel }, { STARTER_MODES }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  (window as any).fixtureStore = useStore;
  const now = Date.now();
  current = {
    id: 'onelist', title: 'New chat', createdAt: now, updatedAt: now, messages: [], mode: 'guardrails', workspaceId: 'p1',
    executionMode: 'worktree', gitIsolation: true, providerId: 'engine', modelId: 'qwen4-35b-a3b', savedModeId: 'night-shift', approachSkills: ['review'], savedPromptIds: ['p-style'],
  };
  const providers = [{ id: 'engine', kind: 'llamacpp', name: 'Nekko Engine', label: 'Nekko Engine', enabled: true, baseUrl: 'http://127.0.0.1:1/v1' }];
  const settings = {
    workspaces: [{ id: 'p1', name: 'Acme app', path: '/code/acme', addedAt: 1 }], providers, mcpServers: [],
    defaultChatMode: 'guardrails', gitManagement: { mode: 'worktree' }, effort: 'normal',
    savedModes: [
      { id: 'night-shift', name: 'Night shift', icon: 'sparkle', options: { ...STARTER_MODES[0].options, mode: 'yolo' } },
      { id: 'reviews', name: 'Reviews', icon: 'sparkle', options: { ...STARTER_MODES[0].options, mode: 'ask' } },
      ...STARTER_MODES,
    ],
    defaultSavedModeId: 'night-shift',
    prompts: [{ id: 'p-style', name: 'House style', body: 'Short sentences.' }], showTips: false, agentActivityAnimation: false,
  };
  useStore.setState({ sessions: [], sessionsLoaded: true, workspaces: [], terminals: [], computers: [], providers, providersLoaded: true, settings, refreshSettings: async () => {} } as any);
  function Panel() {
    const [session, setSession] = React.useState(current);
    const [room, setRoom] = React.useState(window.innerWidth);
    React.useEffect(() => { const on = () => setRoom(window.innerWidth); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
    return <ModePanel session={session} isCloudModel={false} modelId={session.modelId} providerId={session.providerId}
      onChange={(next: any) => { current = next; setSession(next); }} onSandboxSetup={() => {}} style={{ left: 12, top: 12, width: Math.min(980, room - 24), maxHeight: 736 }} />;
  }
  createRoot(document.getElementById('root')!).render(
    <main style={{ height: '100vh', background: 'var(--paper)', color: 'var(--ink)' }}><Panel /></main>,
  );
});
