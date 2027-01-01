// The new onboarding model steps (local, cloud, setting up, ready) inside the real wizard frame, on a stub
// bridge: no network, engine or real data. ?s= picks the scenario: found, fresh, modest, cloud, cloud-modest, setup, failed, failed-cloud.
import recs from '../src/renderer/components/engine/recommendations.fixture.json';
const q = new URLSearchParams(location.search);
const scenario = q.get('s') || 'fresh';
(window as any).nekkoChrome = { platform: 'darwin', systemLanguages: ['en-US'], titleBarHeight: 38, setTitleBarOverlay: () => {}, serviceControl: async () => ({}), reportNotificationVisibility: () => {}, displays: { displayId: null, list: async () => ({}), report: () => {}, onChange: () => () => {}, onPlaced: () => () => {} } };
const modest = scenario === 'modest' || scenario === 'cloud-modest';
const found = scenario === 'found' || scenario === 'setup';
const folders = [
  { id: 'primary', path: '/n', provider: 'nekko', enabled: true, exists: true, modelCount: 0, sizeBytes: 0, primary: true },
  { id: 'ollama', path: '/o', provider: 'ollama', enabled: true, exists: true, modelCount: 3, sizeBytes: 1 },
  { id: 'lmstudio', path: '/l', provider: 'lmstudio', enabled: true, exists: true, modelCount: 1, sizeBytes: 1 },
];
const lm = (id: string, name: string, folderId: string, gb: number) => ({ id, name, path: `/m/${id}.gguf`, sizeBytes: gb * 1e9, addedAt: 0, folderId, modality: 'chat' });
const models = found ? [lm('o1', 'llama3.1:8b', 'ollama', 4.9), lm('o2', 'qwen2.5-coder:7b', 'ollama', 4.7), lm('o3', 'gemma3:4b', 'ollama', 3.3), lm('l1', 'Mistral 7B Instruct', 'lmstudio', 4.4)] : [];
const chat: any = (recs as any)[modest ? 'cpu' : 'rtx4060'].tasks.find((t: any) => t.task === 'chat').pick;
const jobs = scenario === 'setup' ? [{ id: `model:${chat.repo}:${chat.downloadLabel}`, group: `model:${chat.repo}:${chat.downloadLabel}`, kind: 'model', label: chat.name, target: chat.repo, state: 'downloading', receivedBytes: 2.6e9, totalBytes: 5.7e9, startedAt: 1 }] : [];
const settings: any = { providers: [], workspaceFolders: [], workspaces: [], theme: 'system', mascotEnabled: true, experimental: {}, agent: {} };
const failing = scenario.startsWith('failed');
// A Claude account is connected, and the one model picked for this computer fails.
const connected: any[] = scenario === 'failed-cloud' ? [{ id: 'c1', kind: 'claude-code', label: 'Claude', enabled: true }] : [];
const bridge: any = {
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'darwin' }), getSettings: async () => ({ ...settings }), updateSettings: async (p: any) => ({ ...Object.assign(settings, p) }),
  listProviders: async () => connected, probeProviders: async () => [], listModels: async () => [],
  machineRecommendations: async () => (recs as any)[modest ? 'cpu' : 'rtx4060'],
  engineModels: async () => models, engineFolders: async () => ({ folders, suggestions: [] }),
  engineStatus: async () => ({ running: false, install: { binPath: 'engine', recommended: { id: 'b' } } }),
  engineDownloads: async () => jobs, engineDownloadModel: async () => failing ? { ok: false, message: 'Not enough disk space: this model needs 5.7 GB.' } : { ok: true, message: '' }, engineInstall: async () => ({ ok: true, message: '' }),
  engineCatalog: async () => [{ id: 'google/gemma-3-4b-it-qat-GGUF', name: 'Gemma 3 4B', owner: 'google', tags: [], quants: [{ label: 'Q4_K_M', file: 'g.gguf', sizeBytes: 3.3e9 }] }, { id: 'google/gemma-3-27b-GGUF', name: 'Gemma 3 27B', owner: 'google', tags: [], quants: [{ label: 'Q4_K_M', file: 'g27.gguf', sizeBytes: 16.5e9 }] }],
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
(async () => {
  const [{ createRoot }, React, { WizardShell }, { LocalModelsStep }, { CloudModelsStep, useModelsNextLabel }, { ModelsSetupStep }, setup, { useStore }, { UpdateProvider }] = await Promise.all([
    import('react-dom/client'), import('react'),
    import('../src/renderer/components/onboarding/WizardShell'), import('../src/renderer/components/onboarding/LocalModelsStep'), import('../src/renderer/components/onboarding/CloudModelsStep'),
    import('../src/renderer/components/onboarding/ModelsSetupStep'), import('../src/renderer/components/onboarding/modelsSetup'), import('../src/renderer/store'), import('../src/renderer/components/UpdateBanner'),
  ]);
  await import('@fontsource-variable/geist'); await import('@fontsource-variable/geist-mono'); await import('../src/renderer/styles.css');
  document.documentElement.dataset.theme = 'dark';
  const R: any = recs;
  const pick = (name: string) => { const o = R[modest ? 'cpu' : 'rtx4060'].tasks.map((t: any) => t.pick).find((p: any) => p?.name === name); return { key: `${o.repo}:${o.downloadLabel}`, repo: o.repo, quant: o.downloadLabel, name: o.name, job: 'Everyday help', bytes: o.downloadBytes, fit: 'Runs well', tight: false, forYou: true, files: o.files }; };
  if (scenario === 'cloud' || scenario === 'cloud-modest' || scenario === 'setup') setup.useModelsSetup.setState({ seeded: true, picks: [pick(chat.name)], cloud: ['claude-code', 'chatgpt', 'anthropic'] });
  if (failing) setup.useModelsSetup.setState({ seeded: true, picks: [pick(chat.name)], cloud: [] });
  const start = { cloud: 1, 'cloud-modest': 1, setup: 2, failed: 2, 'failed-cloud': 2 }[scenario as string] ?? 0;
  const steps = [{ id: 'models', title: 'Models on this computer' }, { id: 'cloud', title: 'Cloud models' }, { id: 'setup', title: 'Setting up' }, { id: 'look', title: 'Done' }];
  function Harness() {
    const [i, setI] = React.useState(start);
    const ref = React.useRef<any>(null);
    const label = useModelsNextLabel();
    const next = async () => { if ((await ref.current?.()) === false) return; setI((x: number) => Math.min(3, x + 1)); };
    return React.createElement(WizardShell, { steps, index: i, onBack: () => setI((x: number) => Math.max(0, x - 1)), onNext: next, onSkipStep: next, onSkipAll: () => {}, onGoTo: setI, nextLabel: i === 1 ? label : 'Next', showSkipStep: false, wide: true },
      i === 0 && React.createElement(LocalModelsStep, { commitRef: ref }), i === 1 && React.createElement(CloudModelsStep, { commitRef: ref }), i === 2 && React.createElement(ModelsSetupStep, { commitRef: ref }), i === 3 && React.createElement('p', null, 'Next step'));
  }
  useStore.setState({ providers: connected, settings } as any);
  createRoot(document.getElementById('root')!).render(React.createElement(UpdateProvider, null, React.createElement(Harness)));
})();
