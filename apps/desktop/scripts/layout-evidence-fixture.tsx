// Synthetic full-App fixture for layout evidence. Sets up the desktop chrome
// bridge (macOS) before any renderer module loads; never contacts a host.
// Two screens, the main window on the first, so the Dynamic toolbar shows its Screens control.
const screensState = { placement: 'empty-first', displays: [1, 2].map((n) => ({ id: String(n), label: String(n), bounds: { x: (n - 1) * 1728, y: 0, width: 1728, height: 1117 }, main: n === 1, primary: n === 1, enabled: n === 1, self: n === 1, scaleFactor: 2 })) };
// Sandboxes swap the screens (e.g. one screen with three desktops) through `screensFixture`.
const screensFixture: any = { state: screensState, emit: (_: unknown) => {} };
(window as any).screensFixture = screensFixture;
const current = async () => screensFixture.state;
const displays = { displayId: localStorage.getItem('fixture.displayId'), list: current, toggle: current, setPlacement: current, toggleDesktop: current, setSpacesMode: current, go: async () => 'ok', report: () => {}, claim: async () => 'main', onChange: (cb: (s: unknown) => void) => { screensFixture.emit = cb; return () => {}; }, onPlaced: () => () => {} };
// A sandbox can open the App as a second screen's window (localStorage 'fixture.displayId') before a reload.
// A sandbox can pick Windows chrome (localStorage 'fixture.platform') before a reload.
(window as any).nekkoChrome = { platform: localStorage.getItem('fixture.platform') ?? 'darwin', titleBarHeight: 38, setTitleBarOverlay: () => {}, ...((window as any).nekkoTestZoom ? { setPageZoom: (window as any).nekkoTestZoom } : {}), serviceControl: async () => ({}), reportNotificationVisibility: () => {}, displays };
const now = Date.now();
const provider = { id: 'fixture', kind: 'openai', enabled: true, label: 'ChatGPT (subscription)', auth: 'subscription', tokenKey: 'fixture' };
const session = (id: string, title: string, workspaceId?: string) => ({ id, title, createdAt: now, updatedAt: now - 3600e3, providerId: 'fixture', modelId: 'gpt-fixture', mode: 'agent', chatType: 'multimodal', workspaceId, messages: [], attachments: [], queuedPrompts: [] });
const records = [session('a', 'Persist quota history'), session('b', 'Diagnose failed build'), session('c', 'Audit sandbox policy'), session('d', 'New chat')];
const settings = { providers: [provider], workspaceFolders: [], workspaces: [], theme: 'dark', experimental: {}, agent: {}, guardrails: [], ui: { onboarded: true }, onboarded: true, firstPromptIntroSeen: true, showTips: false, commandWall: JSON.parse(localStorage.getItem('fixture.commandWall') ?? 'null') ?? { zonesIntro: true } };
const linkListeners = new Set<(url: string) => void>();
(window as any).openDeepLink = (url: string) => linkListeners.forEach((listener) => listener(url));
const agentListeners = new Set<(event: any) => void>();
const emitAgent = (event: any) => { for (const listener of agentListeners) listener(event); };
const cloudListeners = new Set<(status: any) => void>();
const emitCloud = (status: any) => { for (const listener of cloudListeners) listener(status); };
const bridge: any = {
  onCloudStatus: (listener: (status: any) => void) => { cloudListeners.add(listener); return () => cloudListeners.delete(listener); },
  onDeepLink: (listener: (url: string) => void) => { linkListeners.add(listener); return () => linkListeners.delete(listener); },
  onAgentEvent: (listener: (event: any) => void) => { agentListeners.add(listener); return () => agentListeners.delete(listener); },
  sendChat: async (opts: any) => { (window as any).layoutFixture.lastSend = opts; },
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'darwin' }),
  getSettings: async () => settings, updateSettings: async (p: any) => ({ ...Object.assign(settings, p) }), listProviders: async () => [provider],
  listSessionSummaries: async () => [],
  // Next Up imports even an empty book at startup. A null reply raises a toast over the chat.
  todos: async (): Promise<import('@nekko-agent/shared').TodoBook> => ({ rev: 0, todos: [], notes: [] }),
  importTodos: async () => ({ book: await bridge.todos() }),
  // CiRunnersView mounts with the App: its list contract is an array, not null.
  listRunners: async (): Promise<import('@nekko-agent/shared').RunnerView[]> => [],
  getSession: async (id: string) => records.find(s => s.id === id), listModels: async () => [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 }],
  createSession: async () => { const s = session('n' + records.length, 'New chat'); records.push(s); return s; },
  // Settings mounts every page at once, so these lists are asked for as soon as it opens.
  listComputers: async () => [], engineModels: async () => [], listRunnerImages: async () => [], telemetryStatus: async () => ({ configured: false }), importBatches: async () => [], getRemoteStatus: async () => ({ enabled: false, devices: [] }),
  getStorageUsage: async () => ({ measuring: true, measuredAt: null, disk: null, categories: [] }),
  listTerminals: async () => [], listRunners: async () => [],
  listSkillSources: async () => [], skillTargets: async () => [],
  listConnectors: async () => [], getMessagingStatus: async () => ({}),
  // A sandbox can seed agent states (localStorage 'fixture.pending' / 'fixture.running') before a reload.
  hasOldMergedWorktrees: async () => localStorage.getItem('fixture.merged') === 'true',
  pendingInput: async () => JSON.parse(localStorage.getItem('fixture.pending') ?? '{}'), getDiskSpace: async () => JSON.parse(localStorage.getItem('fixture.disk') ?? 'null'), runningSessions: async () => JSON.parse(localStorage.getItem('fixture.running') ?? '[]'), listTasks: async () => [],
  listInstalledSkills: async () => [], listExternalSkills: async () => [], listTools: async () => [], getMcpStatus: async () => [], listSkills: async () => [], listShells: async () => [], listChanges: async () => [], listFiles: async () => [], getUsageSummary: async () => null,
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }), getGitStatus: async () => ({ repo: false }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
import('@nekko-agent/shared').then(async ({ summarizeSession }) => {
  // A sandbox can seed what the engine would add to a summary (localStorage 'fixture.summaries', by chat id).
  bridge.listSessionSummaries = async () => {
    const seeded = JSON.parse(localStorage.getItem('fixture.summaries') ?? '{}');
    return records.map(summarizeSession).map((s) => ({ ...s, ...seeded[s.id] }));
  };
  const [{ createRoot }, React, { App }, { useStore }, { putCachedSession }, { UpdateProvider }] = await Promise.all([import('react-dom/client'), import('react'), import('../src/renderer/App'), import('../src/renderer/store'), import('../src/renderer/sessionCache'), import('../src/renderer/components/UpdateBanner')]);
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  records.forEach(putCachedSession);
  document.documentElement.dataset.theme = 'dark';
  const root = createRoot(document.getElementById('root')!);
  root.render(React.createElement(UpdateProvider, null, React.createElement(App)));
  // The Settings panels, for account-page-sandbox.cjs (absent in an older source).
  const panels = await import('../src/renderer/components/settingsPanels').then((m) => m.useSettingsPanels, () => undefined);
  (window as any).layoutFixture = { panels, store: useStore, records, bridge, settings, putCachedSession, emitAgent, emitCloud, showSubagentPanel: async () => {
    const { AgentSidebar } = await import('../src/renderer/views/WorkspacesView');
    root.render(React.createElement('div', { style: { height: '100vh', position: 'relative', display: 'flex' } },
      React.createElement(AgentSidebar, { selectedId: 'a', onOpenChat: id => { (window as any).layoutFixture.openedChild = id; }, onOpenTerminal: () => {}, onCreate: async () => {} })));
  }, showSubagentSettings: async () => {
    const { WallLayoutSettings } = await import('../src/renderer/views/WallLayoutSettings');
    const Settings = () => {
      const s = useStore(state => state.settings);
      return React.createElement('main', { style: { padding: 40, maxWidth: 720, margin: 'auto' } },
        React.createElement('h2', { className: 'text-base font-semibold' }, 'Customize · Agents wall'),
        React.createElement(WallLayoutSettings, { settings: s!, update: async p => { const settings = await window.nekko.updateSettings(p); useStore.setState({ settings }); } }));
    };
    root.render(React.createElement(Settings));
  }, showTheme: async () => {
    const { ThemeStep } = await import('../src/renderer/components/onboarding/ThemeStep');
    root.render(React.createElement('main', { style: { padding: 24, minHeight: '100vh', background: 'var(--paper)', color: 'var(--ink)' } },
      React.createElement('div', { style: { maxWidth: 640, margin: 'auto' } }, React.createElement(ThemeStep))));
  }, showStrategy: async () => {
    const { ChatPane } = await import('../src/renderer/components/ChatPane');
    const record = records[0] as any;
    const direct = { tools: 'list', orchestration: 'direct', reason: 'not-needed', modelId: 'gpt-fixture' };
    record.messages = [
      { id: 'u1', role: 'user', content: 'Read the project brief.', createdAt: now - 6000, turnStrategy: direct },
      { id: 'a1', role: 'assistant', content: 'The brief calls for checking both ledgers before the audit.', createdAt: now - 5000 },
      { id: 'u2', role: 'user', content: 'What is the current review cycle?', createdAt: now - 4000, turnStrategy: direct },
      { id: 'a2', role: 'assistant', content: 'The current review cycle is 17 days.', createdAt: now - 3000 },
      { id: 'u3', role: 'user', content: 'Delegate the ledger review and summarize the findings.', createdAt: now - 2000, turnStrategy: { tools: 'code', orchestration: 'coordinator', reason: 'requested', modelId: 'gpt-fixture', subagentModelId: 'gpt-fixture-mini', providerId: 'fixture', effort: 'high', toolCount: 4, codeTools: 38, execution: 'worktree', route: { quality: 'normal', fusion: 'local-first', complex: true, switched: true, reason: 'Complex work, and no local model was ready.' } } },
      { id: 'a3', role: 'assistant', content: 'The two ledgers agree with the audit totals.', createdAt: now - 1000 },
      { id: 'u4', role: 'user', content: 'Ship the fix.', createdAt: now - 800, turnStrategy: { tools: 'claude-code', orchestration: 'external', modelId: 'claude-opus-5-5', subagentModelId: 'sonnet' } },
      { id: 'a4', role: 'assistant', content: 'Pushed and opened the pull request.', createdAt: now - 600 },
    ];
    putCachedSession(record);
    useStore.setState({ providers: [provider], models: [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 }], settings, activeSessionId: 'a' } as any);
    root.render(React.createElement('div', { style: { height: '100vh' } }, React.createElement(ChatPane, { sessionId: 'a' })));
  }, showRetry: async () => {
    const { ChatPane } = await import('../src/renderer/components/ChatPane');
    const record = records[0] as any;
    record.messages = [
      { id: 'u0', role: 'user', content: 'Earlier question', createdAt: now - 6000 },
      { id: 'a0', role: 'assistant', content: 'Earlier answer remains saved.', createdAt: now - 5000 },
      { id: 'u1', role: 'user', content: 'Continue the implementation', createdAt: now - 4000 },
      { id: 'a1', role: 'assistant', content: 'Completed the first step before interruption.', createdAt: now - 3000 },
      { id: 'interrupted', role: 'assistant', content: '_This reply was cut off before it finished. Everything above is kept, resume to carry on from here._', interrupted: true, createdAt: now - 2000 },
    ];
    putCachedSession(record);
    useStore.setState({ providers: [provider], models: [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 }], settings, activeSessionId: 'a' } as any);
    root.render(React.createElement('div', { style: { height: '100vh' } }, React.createElement(ChatPane, { sessionId: 'a' })));
    const { applyEvent } = await import('../src/renderer/liveRuns');
    (window as any).layoutFixture.emit = (event: any) => { applyEvent({ ...event, sessionId: 'a' }); emitAgent({ ...event, sessionId: 'a' }); };
  }, showChatGptRecovery: async (surface: string, scenario: string, before: boolean) => {
    const fixture = (window as any).layoutFixture;
    const { ModelsView } = await import('../src/renderer/views/ModelsView');
    const { ChatPane } = await import('../src/renderer/components/ChatPane');
    const chatgpt = { id: 'gpt-plan', label: 'ChatGPT Personal', kind: 'chatgpt', auth: 'subscription', tokenKey: 'chatgpt:fixture', accountId: 'fixture', enabled: scenario !== 'disabled', baseUrl: 'https://chatgpt.com/backend-api' };
    const alternate = { id: 'api', label: 'OpenAI API', kind: 'openai', enabled: true, baseUrl: 'https://api.openai.com/v1' };
    const providers: any[] = [chatgpt, alternate];
    const picked = scenario === 'alternate' ? alternate : chatgpt;
    const record: any = { ...session('new-' + scenario, 'New chat'), providerId: picked.id, modelId: scenario === 'rejected' ? undefined : 'gpt-fixture' };
    const prior = records.findIndex(s => s.id === record.id);
    if (prior >= 0) records[prior] = record; else records.push(record);
    putCachedSession(record);
    let healthy = false;
    const actions = { started: [] as string[], saved: [] as any[], sent: [] as any[], tested: [] as string[] };
    fixture.chatGptActions = actions;
    const rejection = 'ChatGPT sign-in expired or was rejected. Sign in again.';
    const unavailable = "ChatGPT's model catalog is unavailable. Check your connection, then retry.";
    const connected = () => ({ connected: true, provider: 'chatgpt', tokenKey: chatgpt.tokenKey, state: 'success', expiresAt: now + 86400e3 });
    const oauthListeners = new Set<(status: any) => void>();
    const list = (id: string) => id === alternate.id || healthy || scenario === 'on-send' ? [{ id: 'gpt-fixture', providerId: id, name: 'GPT fixture' }] : [];
    bridge.listProviders = async () => providers;
    bridge.listModels = async (id: string) => list(id);
    bridge.listModelsStatus = async (id: string) => ({ models: list(id), error: id !== chatgpt.id || healthy || scenario === 'disabled' || scenario === 'on-send' ? undefined : scenario === 'outage' || before ? unavailable : rejection });
    bridge.testProvider = async (id: string) => {
      actions.tested.push(id);
      if (id !== chatgpt.id || healthy || scenario === 'on-send') return { ok: true, message: 'Connected' };
      return { ok: false, message: scenario === 'outage' ? 'Network unavailable' : before ? 'chatgpt 401: Unauthorized' : rejection };
    };
    bridge.oauthStatus = async () => connected(); // Metadata still says connected after a revocation.
    bridge.onOAuthStatus = (callback: (status: any) => void) => { oauthListeners.add(callback); return () => oauthListeners.delete(callback); };
    bridge.oauthBegin = async (kind: string) => { actions.started.push(kind); return { id: 'fake-login', mode: 'loopback', authUrl: 'https://example.invalid' }; };
    bridge.openPath = async () => {}; // Never open a real browser.
    bridge.oauthCancel = async () => {};
    fixture.completeChatGpt = () => { healthy = true; for (const fn of oauthListeners) fn(connected()); };
    bridge.saveProvider = async (p: any) => { healthy = true; actions.saved.push(p); };
    bridge.setSessionOptions = async (_id: string, patch: any) => Object.assign(record, patch);
    bridge.getUsageSummary = async () => ({ bySession: {}, bySessionAvoidedCosts: {} });
    const { applyEvent } = await import('../src/renderer/liveRuns');
    bridge.sendChat = async (opts: any) => {
      actions.sent.push(opts);
      record.messages = [{ id: 'prompt', role: 'user', content: opts.text, createdAt: now }];
      if (opts.providerId === chatgpt.id && !healthy) {
        const error = { type: 'error', sessionId: record.id, providerId: opts.providerId, message: before ? 'chatgpt 401: Unauthorized' : rejection } as const;
        applyEvent(error); emitAgent(error);
      }
    };
    useStore.setState({ providers, activeProviderId: picked.id, activeModelId: record.modelId ?? null, providersLoaded: true, settings: { ...settings, providers }, activeSessionId: record.id });
    root.render(React.createElement('main', { style: { padding: 24, height: '100vh', overflow: 'auto', background: 'var(--paper)' } },
      surface === 'models' ? React.createElement(ModelsView, { key: performance.now() })
        : React.createElement(ChatPane, { key: performance.now(), cleanStart: true, sessionId: record.id })));
  }, showProviderCleanup: async () => {
    const { ModelsView } = await import('../src/renderer/views/ModelsView');
    const providers: any[] = [
      { id: 'claude', kind: 'claude-code', label: 'Claude subscription', enabled: true, claudeCode: {} },
      { id: 'chatgpt', kind: 'chatgpt', label: 'ChatGPT (subscription)', enabled: true, auth: 'subscription', tokenKey: 'fixture', accountId: 'fixture-account', baseUrl: 'https://chatgpt.com/backend-api' },
    ];
    bridge.listProviders = async () => providers;
    bridge.testProvider = async () => ({ ok: true });
    bridge.listModelsStatus = async (id: string) => ({ models: [{ id: id === 'claude' ? 'sonnet' : 'gpt-fixture', name: id === 'claude' ? 'Claude Sonnet' : 'GPT fixture', providerId: id }] });
    bridge.getClaudeCodeStatus = async () => ({ installed: true, version: '2.1.319', loggedIn: true, email: 'person@example.test', subscriptionType: 'pro', orgName: 'Personal' });
    bridge.oauthStatus = async () => ({ provider: 'chatgpt', connected: true, state: 'connected', expiresAt: Date.now() + 9 * 86400e3 });
    bridge.getLimits = async (key: string) => ({ updatedAt: now, staleAfterMs: 300000, planType: 'pro', windows: [{ id: 'weekly', label: '7-day', scope: 'weekly', usedPercent: 41, resetAt: Date.now() + 5 * 86400e3, status: 'allowed' }] });
    useStore.setState({ providers, activeModelId: 'gpt-fixture' } as any);
    root.render(React.createElement('main', { style: { padding: 24, height: '100vh', overflow: 'auto', background: 'var(--paper)' } }, React.createElement('h2', { className: 'models-section-heading', style: { marginBottom: 24 } }, 'Cloud providers'), React.createElement(ModelsView, { key: performance.now() })));
  }, showProviderSetupCleanup: async (surface: 'add' | 'onboarding' | 'choices') => {
    const { AddProvider } = await import('../src/renderer/components/providers/AddProvider');
    const { ProvidersStep } = await import('../src/renderer/components/onboarding/ProvidersStep');
    const { ProviderChoices } = await import('../src/renderer/components/providers/ProviderChoices');
    useStore.setState({providers: []});
    bridge.listProviders = async () => [];
    bridge.oauthStatus = async () => ({provider:'chatgpt', connected:false, state:'idle'});
    bridge.probeProviders = async () => [];
    const noop = () => {};
    const content = surface === 'onboarding' ? React.createElement(ProvidersStep, {key: performance.now()}) : surface === 'choices' ? React.createElement(ProviderChoices, {onPick:noop, current:'gemini', cloudOnly:true}) : React.createElement(AddProvider, {onDone:noop, fixedKind:'chatgpt'});
    root.render(React.createElement('main', {style: {padding:24, height:'100vh', overflow:'auto', background:'var(--paper)'}}, content));
  }, showFolderComposer: async (cleanStart = false, expert = true, surface: 'full' | 'window' | 'composer' = 'window', draftText = 'Please help improve the project layout and check the changes.') => {
    const { ChatPane } = await import('../src/renderer/components/ChatPane');
    localStorage.setItem('nekko.chatMode', expert ? 'expert' : 'simple');
    const { saveDraft } = await import('../src/renderer/composerDrafts');
    const record = { ...records[0], id: `folders-${cleanStart}-${expert}-${surface}` } as any;
    records[0] = record;
    saveDraft(record.id, { text: draftText, images: [] });
    record.mode = 'ask';
    record.workspaceId = 'code';
    record.supportingWorkspaceIds = [];
    record.messages = cleanStart ? [] : [{ id: 'u', role: 'user', content: 'Check the project layout.', createdAt: now }, { id: 'r', role: 'assistant', content: 'Ready to work in the selected folder.', createdAt: now }];
    const folders = [{ id: 'code', name: 'code', path: 'C:/fixture/code' }, { id: 'docs', name: 'docs', path: 'C:/fixture/docs' }];
    Object.assign(settings, { workspaces: folders, themePreset: 'x-plum-dark' });
    bridge.setSessionWorkspace = async (_id: string, workspaceId: string) => { record.workspaceId = workspaceId; return { ...record }; };
    bridge.setSessionSupportingWorkspaces = async (_id: string, ids: string[]) => { record.supportingWorkspaceIds = ids; return { ...record }; };
    bridge.setSessionOptions = async (_id: string, patch: any) => { Object.assign(record, patch); return { ...record }; };
    // A sandbox can shape the chat (messages, privacy, incognito) before it mounts.
    (window as any).layoutFixture.composerSeed?.(record);
    putCachedSession(record);
    useStore.setState({ providers: [provider], models: [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 }], sessions: records.map(summarizeSession), settings: { ...settings }, activeSessionId: record.id, running: new Set() } as any);
    root.render(React.createElement('div', { className: surface === 'window' ? 'wall-composer' : undefined, style: { height: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', padding: 16 } }, React.createElement(ChatPane, { key: `folders-${cleanStart}-${expert}-${surface}`, sessionId: record.id, cleanStart, surface: surface === 'composer' ? 'composer' : 'full', commandCenter: surface === 'window', header: surface === 'composer' ? React.createElement('span', null, 'Active chat') : undefined })));
  }, showComposer: async (surface: 'full' | 'composer' | 'window' = 'composer', cleanStart = false) => {
    const { ChatPane } = await import('../src/renderer/components/ChatPane');
    useStore.setState({ providers: [provider], models: [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 }], settings, activeSessionId: 'a', running: new Set(['a']) } as any);
    bridge.abortChat = async (id: string) => { (window as any).layoutFixture.lastAbort = id; };
    bridge.queuePrompt = async (id: string, prompt: any) => { (window as any).layoutFixture.lastQueue = { sessionId: id, prompt }; return records.find(s => s.id === id); };
    root.render(React.createElement('div', { className: surface === 'window' ? 'wall-composer' : undefined, style: { height: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', padding: 24 } }, React.createElement(ChatPane, { key: surface, sessionId: 'a', cleanStart, surface: surface === 'window' ? 'full' : surface, commandCenter: surface === 'window', header: surface === 'composer' ? React.createElement('span', null, 'Persist quota history') : undefined })));
  }, showPrLifecycle: async (stream = false) => {
    const { ChatPane } = await import('../src/renderer/components/ChatPane');
    const { applyEvent } = await import('../src/renderer/liveRuns');
    const url = 'https://github.com/example/project/pull/42';
    const record = records[0] as any;
    const startedAt = now - 10000;
    const pr = { url, owner: 'example', repo: 'project', number: 42, title: 'Keep pull requests visible in chat', state: stream ? 'open' : 'merged', isDraft: false, additions: 12, deletions: 3, changedFiles: 2, checks: 'passing', source: 'gh', mergedAt: new Date(startedAt + 5000).toISOString() };
    record.messages = [{ id: 'prompt', role: 'user', content: 'Ship this change.', createdAt: startedAt }];
    const steps = [
      { id: 'create', command: 'gh pr create --draft --fill', output: url },
      { id: 'draft', command: 'gh pr ready 42 --undo --repo example/project', output: '✓ Pull request example/project#42 is converted to "draft"' },
      { id: 'ready', command: 'gh pr ready 42 --repo example/project', output: '✓ Pull request example/project#42 is marked as "ready for review"' },
      { id: 'auto', command: 'gh pr merge 42 --auto --repo example/project', output: '✓ Pull request example/project#42 will be automatically merged via squash when all requirements are met' },
      { id: 'queue', command: 'gh pr merge 42 --auto --repo example/project', output: '✓ Added pull request example/project#42 to the merge queue' },
      { id: 'merge', command: 'gh pr merge 42 --repo example/project', output: '✓ Merged pull request example/project#42' },
    ];
    let tick = startedAt;
    const emit = (step: typeof steps[number]) => {
      const call = { id: step.id, name: 'bash', input: { command: step.command } };
      const result = { toolCallId: step.id, output: step.output };
      record.messages.push({ id: `call_${step.id}`, role: 'assistant', content: '', createdAt: ++tick, toolCalls: [call] });
      record.messages.push({ id: `result_${step.id}`, role: 'tool', content: step.output, createdAt: ++tick, toolResult: result });
      if (stream) {
        const events = [{ type: 'tool_call', call }, { type: 'tool_result', result }];
        for (const event of events) { applyEvent({ ...event, sessionId: 'a' } as any); emitAgent({ ...event, sessionId: 'a' }); }
      }
    };
    if (!stream) { steps.forEach(emit); record.messages.push({ id: 'answer', role: 'assistant', content: 'Merged. The change is now on main.', createdAt: startedAt + 6000 }); }
    bridge.listSessionPrs = async () => [pr];
    bridge.openPath = async (href: string) => { (window as any).layoutFixture.lifecycle.openedUrl = href; };
    bridge.getContextBundle = async () => ({ items: [], totalTokens: 0, budget: 128000 });
    putCachedSession(record);
    useStore.setState({ providers: [provider], models: [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 }], sessions: records.map(summarizeSession), settings, activeSessionId: 'a', prsBySession: { a: [pr] }, running: new Set() } as any);
    root.render(React.createElement('div', { style: { height: '100vh' } }, React.createElement(ChatPane, { key: `pr-${stream}`, sessionId: 'a' })));
    (window as any).layoutFixture.lifecycle = { steps, emit: (index: number) => emit(steps[index]), finish: () => {
      record.messages.push({ id: 'answer', role: 'assistant', content: 'Queued; waiting for required checks.', createdAt: ++tick });
      applyEvent({ type: 'done', sessionId: 'a', messageId: 'answer' });
      emitAgent({ type: 'done', sessionId: 'a', messageId: 'answer' });
    } };
  }, showVisibility: async () => {
    // #1666: a long answer under a plan, with a thought and a tool step before it.
    const { ChatPane } = await import('../src/renderer/components/ChatPane');
    const record = records[0] as any;
    record.messages = [
      { id: 'prompt', role: 'user', content: 'Review the changes and verify the interface.', createdAt: now - 5000 },
      { id: 'work', role: 'assistant', content: '', reasoning: 'Check the project guidance before editing.', toolCalls: [{ id: 'read', name: 'read_file', input: { path: 'README.md' } }], createdAt: now - 4000 },
      { id: 'result', role: 'tool', content: 'Project guidance', toolResult: { toolCallId: 'read', output: 'Project guidance' }, createdAt: now - 3000 },
      { id: 'answer', role: 'assistant', content: Array.from({ length: 30 }, (_, i) => `### Review section ${i + 1}\n\nEach section of the review is long enough to fill the pane, so the transcript has to scroll behind the floating plan and the cat to reach its last row.`).join('\n\n'), createdAt: now - 2000 },
    ];
    record.agentPlan = ['Inspect the interface', 'Make the changes', 'Verify scrolling', 'Publish the result'].map((title, i) => ({ id: String(i), title, kind: ['build', 'build', 'verify', 'ship'][i], status: i < 2 ? 'done' : i === 2 ? 'active' : 'pending', createdAt: now, updatedAt: now }));
    putCachedSession(record);
    useStore.setState({ providers: [provider], models: [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 }], sessions: records.map(summarizeSession), settings, activeSessionId: 'a', running: new Set() } as any);
    root.render(React.createElement('div', { style: { height: '100vh' } }, React.createElement(ChatPane, { key: 'visibility', sessionId: 'a' })));
  }, showGreeting: async () => {

    const { ChatPane } = await import('../src/renderer/components/ChatPane');
    useStore.setState({ providers: [provider], models: [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 }], settings, activeSessionId: 'd' } as any);
    root.render(React.createElement('div', { style: { height: '100vh' } }, React.createElement(ChatPane, { sessionId: 'd', cleanStart: true })));
  }, showSkeletons: async () => {
    const { TranscriptSkeleton, RowsSkeleton, LinesSkeleton } = await import('../src/renderer/components/Skeleton');
    const { HairlineSkeleton } = await import('../src/renderer/components/HairlineSkeleton');
    const h = React.createElement;
    const box = (label: string, width: number, child: any) => h('div', { key: label, style: { display: 'grid', gap: 8, width, alignContent: 'start' } }, h('span', { style: { fontSize: 11, opacity: 0.6 } }, label), child);
    root.render(h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 32, padding: 32, background: 'var(--paper)', minHeight: '100vh', color: 'var(--ink)' } },
      box('Chat', 520, h(TranscriptSkeleton)),
      box('Chat list', 260, h(RowsSkeleton, { label: 'Loading your chats', rows: 6 })),
      box('File', 420, h(LinesSkeleton, { label: 'Loading this file', lines: 6 })),
      box('Photo in a reply', 360, h('span', { className: 'artifact-card flex w-full flex-col overflow-hidden rounded-xl border' }, h('span', { className: 'flex p-3 min-h-[140px] w-full' }, h(HairlineSkeleton, { image: true, className: 'flex-1', label: 'Loading photo' }))))));
  }, showPlusMenu: async () => {
    const { CreateMenuRows } = await import('../src/renderer/components/CreateMenu');
    // On the base branch CreateMenuRows read `terminal` to gate the Terminal row (Simple mode hid it);
    // on this branch there is no such prop and all three rows always show. Passing `terminal: false` to
    // whichever version loads keeps the comparison honest.
    root.render(React.createElement('div', { style: { padding: 32, background: 'var(--paper)', minHeight: '100vh', color: 'var(--ink)' } },
      React.createElement('div', { className: 'create-menu card p-1 shadow-(--shadow-float)', style: { width: 'max-content' } },
        React.createElement(CreateMenuRows as any, { onCreate: () => {}, terminal: false }))));
  } };
});
