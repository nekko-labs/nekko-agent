// Real Mode panel for a new chat on a local model (llama.cpp) that never chose
// how tools reach the model, with synthetic records only (no host or user
// data). Used for before/after evidence of #4764: the Code mode switch shows the
// local-model default, and turning it off records the tool list.
window.addEventListener('error', event => console.error(event.error?.stack || event.message));
const noop = () => () => {};
const writes: Array<Array<unknown>> = [];
(window as any).fixtureWrites = writes;
let current: any = null;
(window as any).nekko = new Proxy({
  listTools: async () => [],
  setSessionOptions: async (id: string, patch: object) => { writes.push(['options', id, patch]); current = { ...current, ...patch }; return current; },
  updateSettings: async () => ({}),
}, { get(target, key: string) { return key in target ? target[key as keyof typeof target] : key.startsWith('on') ? noop : async () => null; } });
Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/store'), import('../src/renderer/components/ModePanel')]).then(async ([React, { createRoot }, { useStore }, { ModePanel }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  const now = Date.now();
  current = {
    id: 'q4local', title: 'New chat', createdAt: now, updatedAt: now, messages: [], mode: 'agent', workspaceId: 'p1',
    executionMode: 'worktree', gitIsolation: true, providerId: 'engine', modelId: 'qwen4-35b-a3b',
  };
  const providers = [{ id: 'engine', kind: 'llamacpp', name: 'Nekko Engine', label: 'Nekko Engine', enabled: true, baseUrl: 'http://127.0.0.1:1/v1' }];
  const settings = {
    workspaces: [{ id: 'p1', name: 'Acme app', path: '/code/acme', addedAt: 1 }], providers, mcpServers: [],
    defaultChatMode: 'guardrails', gitManagement: { mode: 'worktree' }, effort: 'normal',
    showTips: false, agentActivityAnimation: false, theme: 'dark', themePreset: 'x-plum-dark',
  };
  useStore.setState({ sessions: [], sessionsLoaded: true, workspaces: [], terminals: [], computers: [], providers, providersLoaded: true, settings, refreshSettings: async () => {} } as any);
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.dataset.preset = 'x-plum-dark';
  function Panel() {
    const [session, setSession] = React.useState(current);
    return <ModePanel session={session} isCloudModel={false} modelId={session.modelId} providerId={session.providerId}
      onChange={(next: any) => { current = next; setSession(next); }} onSandboxSetup={() => {}} style={{ left: 12, top: 12 }} />;
  }
  createRoot(document.getElementById('root')!).render(
    <main style={{ height: '100vh', background: 'var(--paper)', color: 'var(--ink)' }}><Panel /></main>,
  );
});
