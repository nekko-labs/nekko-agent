// #4656: a real renderer, a synthetic host, and no agent events or replay.
const id = 'recovery-chat';
const draft = 'Also check the configuration notes.';
const queued = 'Summarize the verification results.';
const now = Date.now();
const running = new Set<string>();
const calls: { method: string; args: unknown[] }[] = [];
let runningReads = 0;
let holdUntil = 0;
const provider = { id: 'fixture', kind: 'openai', enabled: true, label: 'Fixture provider', auth: 'subscription', tokenKey: 'fixture' };
const models = [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 128000 }];
const record = {
  id, title: 'Review the project changes', providerId: provider.id, modelId: models[0].id,
  mode: 'agent', chatType: 'multimodal', createdAt: now, updatedAt: now,
  messages: [{ id: 'prompt', role: 'user', content: 'Review the project changes before release.', createdAt: now }],
  queue: [queued] as unknown[], attachments: [],
};
const snapshot = () => structuredClone(record);
const log = (method: string, args: unknown[]) => calls.push({ method, args });
const pause = () => new Promise(resolve => setTimeout(resolve, Math.max(0, holdUntil - performance.now())));
const bridge: Record<string, any> = {
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'darwin' }),
  runningSessions: async () => { runningReads++; return [...running]; },
  pendingInput: async () => ({}), getMessagingStatus: async () => ({}),
  listProviders: async () => [provider], listModels: async () => models,
  getSession: async (sid: string) => sid === id ? snapshot() : undefined,
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }),
  getGitStatus: async () => ({ repo: false }),
  abortChat: async (...args: unknown[]) => { log('abortChat', args); await pause(); running.delete(id); },
  queuePrompt: async (...args: unknown[]) => { log('queuePrompt', args); await pause(); record.queue.push(args[1]); return snapshot(); },
  interruptQueuedPrompt: async (...args: unknown[]) => { log('interruptQueuedPrompt', args); await pause(); record.queue.splice(Number(args[1]), 1); },
  sendQueuedPrompt: async (...args: unknown[]) => { log('sendQueuedPrompt', args); await pause(); record.queue.splice(Number(args[1]), 1); },
  sendChat: async (...args: unknown[]) => { log('sendChat', args); throw Error('Unexpected sendChat in queue recovery fixture'); },
};
for (const method of ['listRunners', 'listTerminals', 'listTasks', 'listShells', 'listChanges', 'listFiles', 'listTools', 'listSkills', 'listInstalledSkills', 'listExternalSkills', 'getMcpStatus', 'listConnectors', 'listSkillSources', 'skillTargets']) bridge[method] = async () => [];
Object.assign(window, {
  nekkoChrome: { platform: 'darwin', titleBarHeight: 38, setTitleBarOverlay: () => {}, reportNotificationVisibility: () => {} },
  nekko: new Proxy(bridge, { get(t, key: string) { return t[key] ?? (key.startsWith('on') ? () => () => {} : async () => null); } }),
});

async function main() {
  const [{ createRoot }, React, { App }, { useStore }, { putCachedSession }, { saveDraft }, { summarizeSession }, { DEFAULT_WALL_STATE }, { UpdateProvider }, { getLiveRun }] = await Promise.all([
    import('react-dom/client'), import('react'), import('../src/renderer/App'), import('../src/renderer/store'), import('../src/renderer/sessionCache'),
    import('../src/renderer/composerDrafts'), import('@nekko-agent/shared'), import('../src/renderer/commandWall'), import('../src/renderer/components/UpdateBanner'), import('../src/renderer/liveRuns'),
  ]);
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  const settings = {
    providers: [provider], workspaceFolders: [], workspaces: [], theme: 'dark', experimental: {}, agent: {},
    ui: { onboarded: true }, onboarded: true, firstPromptIntroSeen: true, showTips: false,
    commandWall: {
      ...DEFAULT_WALL_STATE, zonesIntro: true, autoAdd: false, watermark: now,
      root: { id: 'recovery-pane', kind: 'chat', refId: id },
      agentPanel: { ...DEFAULT_WALL_STATE.agentPanel, show: true }, dock: { ...DEFAULT_WALL_STATE.dock, show: false },
    },
  };
  bridge.getSettings = async () => settings;
  bridge.updateSettings = async (patch: object) => ({ ...Object.assign(settings, patch) });
  bridge.listSessionSummaries = async () => [summarizeSession(snapshot() as any)];
  const root = createRoot(document.getElementById('root')!);
  (window as any).recoveryFixture = {
    id, draft, queued, calls,
    async mount(busy: boolean) {
      if (busy) running.add(id); else running.delete(id);
      saveDraft(id, { text: draft, images: [] });
      putCachedSession(snapshot() as any);
      useStore.setState({ view: 'command', providers: [provider], models, activeProviderId: provider.id, activeModelId: models[0].id, sessions: await bridge.listSessionSummaries() } as any);
      root.render(React.createElement(UpdateProvider, null, React.createElement(App)));
    },
    state: () => ({ running: [...running], runningReads, liveRun: !!getLiveRun(id), hostQueue: [...record.queue] }),
    hold: (ms: number) => { holdUntil = performance.now() + ms; },
  };
}
void main();
