// The full App on a fresh install (no providers, setup never finished), so the
// first-run wizard opens over it. Stub bridge: no network, nekkod or real data.
const screens = { placement: 'empty-first', displays: [{ id: '1', label: '1', bounds: { x: 0, y: 0, width: 1728, height: 1117 }, main: true, primary: true, enabled: true, self: true, scaleFactor: 2 }] };
const current = async () => screens;
const displays = { displayId: null, list: current, toggle: current, setPlacement: current, toggleDesktop: current, setSpacesMode: current, go: async () => 'ok', report: () => {}, claim: async () => 'main', onChange: () => () => {}, onPlaced: () => () => {} };
(window as any).nekkoChrome = { platform: 'darwin', systemLanguages: new URLSearchParams(location.search).get('system') === 'es' ? ['it-IT', 'es-MX', 'en-US'] : ['en-US'], titleBarHeight: 38, setTitleBarOverlay: () => {}, serviceControl: async () => ({}), reportNotificationVisibility: () => {}, displays };
const settings: any = { providers: [], workspaceFolders: [], workspaces: [], theme: 'system', mascotEnabled: true, experimental: {}, agent: {} };
const joined: unknown[] = [];
const saved: unknown[] = [];
const account = new URLSearchParams(location.search).has('account');
const bridge: any = {
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'darwin' }),
  getSettings: async () => ({ ...settings }),
  updateSettings: async (p: any) => ({ ...Object.assign(settings, p) }),
  updatesJoin: async (...args: unknown[]) => { joined.push(args); return { ok: true }; },
  // A chat export in Downloads, so Your old chats shows.
  downloadsDir: () => '/Downloads',
  listDir: async () => [{ name: 'data-2026-12-01-09-30-00-batch-0000.zip', path: '/Downloads/data-2026-12-01-09-30-00-batch-0000.zip', dir: false }],
  // ?account: someone who set up another computer signs in on this one.
  cloudStatus: async () => ({ signedIn: account, account: account ? { email: 'sam@example.com', plan: 'free', canSync: false } : null, oauthPending: false, sync: { phase: account ? 'needs-plan' : 'signed-out', enabled: false } }),
  cloudRefresh: async () => bridge.cloudStatus(),
  cloudApi: async (method: string, path: string, body: unknown) => { if (method === 'PUT') saved.push({ path, body }); return { setup: { name: 'Sam', uses: ['code', 'design'], firstTimeAI: false, theme: 'dark', themePreset: 'nebula', internet: true, reports: true } }; },
  importBatches: async () => [],
  listProviders: async () => [], probeProviders: async () => [], listConnectors: async () => [], listRunners: async () => [], listSessionSummaries: async () => [], listModels: async () => [], listTerminals: async () => [],
  pendingInput: async () => ({}), runningSessions: async () => [], listTasks: async () => [],
  listInstalledSkills: async () => [], listExternalSkills: async () => [], listTools: async () => [], getMcpStatus: async () => [], listSkills: async () => [],
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
(async () => {
  const [{ createRoot }, React, { App }, { UpdateProvider }] = await Promise.all([import('react-dom/client'), import('react'), import('../src/renderer/App'), import('../src/renderer/components/UpdateBanner')]);
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  const localization = await import('../src/renderer/i18n') as { syncDocumentLanguage?: () => void };
  localization.syncDocumentLanguage?.();
  createRoot(document.getElementById('root')!).render(React.createElement(UpdateProvider, null, React.createElement(App)));
  const { openSettingsGroup } = await import('../src/renderer/settingsIndex');
  (window as any).onboardingFixture = { settings, joined, saved, openSettings: () => openSettingsGroup('general'), simple: () => ({ mode: localStorage.getItem('nekko.chatMode'), choices: localStorage.getItem('nekko.simpleChoices') }) };
})();
