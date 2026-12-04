// Synthetic full-App fixture for #4063: an engine that answers slowly. Settings and
// the chat list arrive after SETTINGS_MS, a chat's transcript after TRANSCRIPT_MS,
// and nothing is in the session cache, so every loading state is on screen in turn.
// Captured by startup-skeleton-sandbox.cjs through layout-evidence-integration.cjs.
const SETTINGS_MS = 3000;
const TRANSCRIPT_MS = 6000;
const later = <T,>(ms: number, value: () => T) => new Promise<T>((resolve) => setTimeout(() => resolve(value()), ms));
(window as any).nekkoChrome = { platform: 'win32', titleBarHeight: 38, setTitleBarOverlay: () => {}, serviceControl: async () => ({}), reportNotificationVisibility: () => {} };
const now = Date.now();
const provider = { id: 'fixture', kind: 'openai', enabled: true, label: 'ChatGPT (subscription)', auth: 'subscription', tokenKey: 'fixture' };
const message = (role: string, text: string) => ({ id: `${role}-${text.length}`, role, content: text, createdAt: now });
const session = (id: string, title: string) => ({ id, title, createdAt: now, updatedAt: now - 3600e3, providerId: 'fixture', modelId: 'gpt-fixture', mode: 'agent', chatType: 'multimodal', messages: [message('user', 'Why does the app open on a blank Loading screen?'), message('assistant', 'The window held a cover until settings, providers and every open transcript had loaded. It now paints its frame at once and shows skeletons for what is still on the way.')], attachments: [], queuedPrompts: [] });
const records = [session('a', 'Persist quota history'), session('b', 'Diagnose failed build'), session('c', 'Audit sandbox policy')];
const settings = { providers: [provider], workspaceFolders: [], workspaces: [], theme: 'dark', experimental: {}, agent: {}, ui: { onboarded: true }, onboarded: true, firstPromptIntroSeen: true, showTips: false, commandWall: { zonesIntro: true, windows: [{ id: 'w-a', kind: 'chat', sessionId: 'a' }] } };
const bridge: any = {
  onAgentEvent: () => () => {},
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'win32' }),
  getSettings: () => later(SETTINGS_MS, () => settings), updateSettings: async (p: any) => ({ ...Object.assign(settings, p) }),
  listProviders: () => later(SETTINGS_MS, () => [provider]),
  listSessionSummaries: async () => [],
  getSession: (id: string) => later(TRANSCRIPT_MS, () => records.find((s) => s.id === id)),
  listModels: async () => [{ id: 'gpt-fixture', providerId: 'fixture', name: 'GPT fixture', contextWindow: 500000 }],
  listTerminals: async () => [], listRunners: async () => [], listSkillSources: async () => [], skillTargets: async () => [],
  listConnectors: async () => [], getMessagingStatus: async () => ({}), hasOldMergedWorktrees: async () => false,
  pendingInput: async () => ({}), getDiskSpace: async () => null, runningSessions: async () => [], listTasks: async () => [],
  listInstalledSkills: async () => [], listExternalSkills: async () => [], listTools: async () => [], getMcpStatus: async () => [], listSkills: async () => [], listShells: async () => [], listChanges: async () => [], listFiles: async () => [], getUsageSummary: async () => null,
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }), getGitStatus: async () => ({ repo: false }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
import('@nekko-agent/shared').then(async ({ summarizeSession }) => {
  bridge.listSessionSummaries = () => later(SETTINGS_MS, () => records.map(summarizeSession));
  const [{ createRoot }, React, { App }, { UpdateProvider }, wallState] = await Promise.all([import('react-dom/client'), import('react'), import('../src/renderer/App'), import('../src/renderer/components/UpdateBanner'), import('../src/renderer/commandWall')]);
  // A returning user (#4133): the wall, one chat window on it, saved in this browser and in settings alike.
  const wall = wallState.openWallPane(wallState.DEFAULT_WALL_STATE, 'chat', 'a');
  wallState.saveWallState(localStorage, wall);
  (settings as any).commandWall = wallState.toWallSetting(wall);
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  document.documentElement.dataset.theme = 'dark';
  (window as any).fixtureStart = performance.now();
  createRoot(document.getElementById('root')!).render(React.createElement(UpdateProvider, null, React.createElement(App)));
});
