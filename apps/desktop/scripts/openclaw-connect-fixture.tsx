// The real Model Server section, Add provider form and config dialog with a synthetic bridge.
// The plans come from the real writer (crates/nekko-appconfig/examples/fixture_plans.rs) run over a
// scratch config, so the diffs shown are real ones. Never reads a user profile or touches an OpenClaw config.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { ModelsWorkspace } from '../src/renderer/views/ModelsWorkspace';
import type { AppSettings, LocalModel } from '@nekko-agent/shared';
import plans from './openclaw-connect-plans.json';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

Object.assign(window, { nekkoChrome: { platform: 'darwin', titleBarHeight: 38, setTitleBarOverlay: () => {} } });

const model = (id: string, name: string, extra: Partial<LocalModel> = {}): LocalModel & { loaded: boolean } => ({ id, path: `/fixture/${id}`, name, loaded: false, sizeBytes: 5 * 1024 ** 3, addedAt: 1, managed: true, modality: 'chat', ...extra });
const models = [model('qwen3-8b-q4_k_m', 'Qwen3 8B', { loaded: true }), model('gemma-4-e4b', 'Gemma 4 E4B', { modality: 'vision', hasProjector: true })];

const CONFIG = 'C:\\Users\\you\\.openclaw\\openclaw.json';
// What the fixture's "OpenClaw" is doing, changed by the sandbox between captures.
const fx = {
  noModels: false,
  running: true,
  applied: { 'use-nekko': false, 'enable-gateway': false } as Record<string, boolean>,
  config: 'off' as 'off' | 'on' | 'missing' | 'broken',
  calls: [] as unknown[],
  testFailure: '',
  saved: [] as unknown[],
};
const status = () => ({
  app: 'openclaw', label: 'OpenClaw', file: CONFIG,
  exists: fx.config !== 'missing', actions: ['use-nekko', 'enable-gateway'],
  ...(fx.config === 'broken' ? { error: `OpenClaw's config file ${CONFIG} does not parse (line 14, column 3: expected , or } after the value). Nekko left it alone; fix or remove that line and try again.` } : {}),
  facts: fx.config === 'missing' ? undefined : { providerPresent: fx.applied['use-nekko'], providerBaseUrl: fx.applied['use-nekko'] ? 'http://127.0.0.1:11500/v1' : null, defaultModel: null, gatewayPort: 18789, chatCompletionsEnabled: fx.config === 'on' || fx.applied['enable-gateway'], gatewayAuthMode: 'token' },
  applied: Object.fromEntries(Object.entries(fx.applied).filter(([, on]) => on).map(([k]) => [k, { at: '2026-12-01T10:00:00Z', backup: `${CONFIG}.nekko-backup-20261201-100000`, file: CONFIG }])),
  modelServer: { running: fx.running, models: fx.noModels ? 0 : models.length },
});
const plan = (action: string, options: { makeDefault?: boolean } = {}) => {
  fx.calls.push({ plan: action, options });
  if (action === 'use-nekko') {
    if (fx.noModels) throw new Error("Nekko's Model Server has no models yet, so OpenClaw would have nothing to use. Download or load a model first.");
    const p = structuredClone(options.makeDefault ? plans.useNekko : plans.useNekkoKeepDefault) as typeof plans.useNekko & { notes?: string[] };
    if (!fx.running) p.notes = ['The Model Server is not running right now. OpenClaw will get connection errors until you start it.'];
    return p;
  }
  if (action === 'undo:use-nekko') return plans.undoUseNekko;
  if (action === 'enable-gateway') return plans.enableGateway;
  if (action === 'undo:enable-gateway') return plans.undoEnableGateway;
  throw new Error(`no plan for ${action}`);
};

let saved = { providers: [], onboarded: true, defaultProviderId: 'x', defaultModelId: 'y', voice: { enabled: true, engine: 'apple' } } as unknown as AppSettings;
const bridge = {
  engineStatus: async () => ({ install: { binPath: '/fixture/llama-server', available: [] }, running: fx.running, resident: fx.running ? [{ id: 'qwen3-8b-q4_k_m' }] : [], loading: [], log: [], settings: { port: 11500, autoStart: true, autoload: [], bind: 'local' }, memory: { kind: 'unified', budgetBytes: 48 * 1024 ** 3 } }),
  engineModels: async () => (fx.noModels ? [] : [...models]), engineDownloads: async () => [], engineCatalog: async () => [],
  voiceStatus: async () => ({ engine: 'apple', supported: false, apple: { supported: true, installed: true, installing: false, locale: 'en-US' }, whisper: { installed: false, installing: false, progress: 0 } }),
  decisionsCatalog: async () => [], decisionsModels: async () => [], listProviders: async () => [], machineRecommendations: async () => null,
  getSettings: async () => ({ ...saved }), updateSettings: async (patch: Partial<AppSettings>) => (saved = { ...saved, ...patch }),
  appConfigStatus: async () => status(),
  appConfigPlan: async (_app: string, action: string, options?: { makeDefault?: boolean }) => plan(action, options),
  appConfigApply: async (_app: string, action: string, options: unknown, fingerprint: string) => {
    fx.calls.push({ apply: action, options, fingerprint });
    if (action.startsWith('undo:')) fx.applied[action.slice(5)] = false;
    else fx.applied[action] = true;
    return { ok: true, changed: true, file: CONFIG, backup: `${CONFIG}.nekko-backup-20261201-100000` };
  },
  testProviderConfig: async (p: unknown) => { fx.calls.push({ test: p }); return fx.testFailure ? { ok: false, message: fx.testFailure } : { ok: true, message: 'Connected' }; },
  saveProvider: async (p: unknown) => { fx.saved.push(p); },
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return Reflect.get(t, k); if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

const root = createRoot(document.getElementById('root')!);
const theme = (t: 'dark' | 'light') => { useStore.setState((state) => ({ settings: { ...state.settings!, theme: t, themePreset: t === 'dark' ? 'x-plum-dark' : 'x-plum-white' } })); useStore.getState().applyTheme(); };
let n = 0;
// A connected cloud account, so an empty library shows the Models page and not first-run setup.
const account = { id: 'cloud', kind: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', enabled: true };
const mountModels = () => { useStore.setState({ settings: { ...saved }, providers: [account] as never, view: 'models', activeModelId: 'cloud-fixture' }); root.render(<ModelsWorkspace key={`m${n++}`} />); };
const mountPreset = () => Promise.all([import('../src/renderer/components/providers/AddProvider'), import('../src/renderer/views/ModelsView')]).then(([{ AddProvider }, { ProviderShortcuts }]) => {
  useStore.setState({ settings: { ...saved } });
  root.render(<main key={`p${n++}`} style={{ padding: 20, color: 'var(--ink)', background: 'var(--paper)', minHeight: '100vh' }}>
    <section className="models-providers">
      <div className="models-provider-bar"><ProviderShortcuts open={'openclaw' as never} onAdd={() => {}} /></div>
      <div className="provider-setup"><AddProvider fixedKind={'openclaw' as never} onDone={() => fx.calls.push({ done: true })} /></div>
    </section>
  </main>);
});
Object.assign(window, { fixture: { fx, mountModels, mountPreset, theme } });
