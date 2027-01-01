import { summarizeSession } from '@nekko-agent/shared';
import recommendations from '../src/renderer/components/engine/recommendations.fixture.json';
// The full App after setup, as any build shows it: Settings > Developer needs no
// dev-server flag. Stub bridge: no network, nekkod or real data.
const screens = { placement: 'empty-first', displays: [{ id: '1', label: '1', bounds: { x: 0, y: 0, width: 1728, height: 1117 }, main: true, primary: true, enabled: true, self: true, scaleFactor: 2 }] };
const current = async () => screens;
const displays = { displayId: null, list: current, toggle: current, setPlacement: current, toggleDesktop: current, setSpacesMode: current, go: async () => 'ok', report: () => {}, claim: async () => 'main', onChange: () => () => {}, onPlaced: () => () => {} };
(window as any).nekkoChrome = { platform: 'darwin', systemLanguages: ['en-US'], titleBarHeight: 38, setTitleBarOverlay: () => {}, onPageReloading: () => {}, serviceControl: async () => ({}), reportNotificationVisibility: () => {}, displays };
// One provider and one earlier chat, so the first-chat screen only shows when Settings > Developer asks.
const provider = { id: 'fixture', kind: 'openai', enabled: true, label: 'Fixture provider', auth: 'subscription', tokenKey: 'fixture' };
const models = [{ id: 'fixture-model', providerId: 'fixture', name: 'Fixture model', contextWindow: 128000 }];
const makeSession = (id: string, exchangeCount = 0) => ({ id, title: id, createdAt: Date.now(), updatedAt: Date.now(), providerId: 'fixture', modelId: 'fixture-model', mode: 'agent', chatType: 'multimodal', messages: [], attachments: [], queuedPrompts: [], exchangeCount });
const records: any[] = [makeSession('earlier', 3), { ...makeSession('photo', 1), chatType: 'image' }, { ...makeSession('video', 1), chatType: 'video' }];
let serial = 0;
const settings: any = {
  providers: [provider], defaultProviderId: 'fixture', defaultModelId: 'fixture-model', workspaceFolders: [], workspaces: [], theme: 'system', mascotEnabled: true, experimental: {}, agent: {},
  userName: 'Philip', uses: ['code'],
  onboarding: { version: 1, completedAt: 1, steps: { welcome: 'done', updates: 'skipped', you: 'done' }, terms: { version: '2026-12-07', at: 1 } },
};
const bridge: any = {
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'darwin' }),
  getSettings: async () => ({ ...settings }),
  updateSettings: async (p: any) => ({ ...Object.assign(settings, p) }),
  updatesJoin: async () => ({ ok: true }),
  listDir: async () => [],
  // One model installed, so the Models page only shows its first-model screen when Settings > Developer asks.
  engineModels: async () => [{ id: 'r/qwen.gguf', name: 'Qwen3.5 9B', path: '/m/qwen.gguf', sizeBytes: 1, addedAt: 0 }],
  cloudStatus: async () => ({ signedIn: false }),
  importBatches: async () => [],
  createSession: async (workspaceId: string) => { const s = { ...makeSession(`new-${++serial}`), workspaceId }; records.push(s); return s; },
  getSession: async (id: string) => records.find((s) => s.id === id),
  engineDownloads: async () => [],
  engineStatus: async () => ({ install: { binPath: '/engine/llama-server' }, running: false, resident: [], log: [], port: 0, settings: {} }),
  machineRecommendations: async () => (recommendations as unknown as Record<string, unknown>).rtx4060,
  listProviders: async () => [provider], probeProviders: async () => [], listConnectors: async () => [], listRunners: async () => [], listSessionSummaries: async () => records.map((r) => ({ ...summarizeSession(r), exchangeCount: r.exchangeCount })), listModels: async () => models, listTerminals: async () => [],
  listMemory: async () => [], pendingInput: async () => ({}), runningSessions: async () => [], listTasks: async () => [],
  listInstalledSkills: async () => [], listExternalSkills: async () => [], listTools: async () => [], getMcpStatus: async () => [], listSkills: async () => [],
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
(async () => {
  const [{ createRoot }, React, { App }, { UpdateProvider }, { openSettingsGroup }, { useStore }] = await Promise.all([import('react-dom/client'), import('react'), import('../src/renderer/App'), import('../src/renderer/components/UpdateBanner'), import('../src/renderer/settingsIndex'), import('../src/renderer/store')]);
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  // StrictMode, as main.tsx has it: effects run cleanup once before the real mount.
  createRoot(document.getElementById('root')!).render(React.createElement(React.StrictMode, null, React.createElement(UpdateProvider, null, React.createElement(App))));
  (window as any).developerFixture = { settings, openSettings: openSettingsGroup, go: (view: any) => useStore.getState().setView(view), openChat: (id: string) => useStore.getState().focusChatOnWall(id) };
})();
