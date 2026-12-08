// The real Agent apps section with a synthetic bridge: a made-up set of installed apps, no binary is
// ever run, no config is touched. The OpenClaw diff comes from the real writer
// (crates/nekko-appconfig/examples/fixture_plans.rs) over a scratch config.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { acpAgentApps } from '@nekko-agent/shared';
import { useStore } from '../src/renderer/store';
import { AgentApps } from '../src/renderer/components/agentapps/AgentApps';
import { GfBotsIcon } from '../src/renderer/gentleface-icons';
import plans from './openclaw-connect-plans.json';
import appPlans from './agent-apps-plans.json';
import { AppConfigDialog } from '../src/renderer/components/appconfig/AppConfigDialog';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

// What this fixture's computer has installed, with the versions `--version` would print.
const INSTALLED: Record<string, string> = {
  'claude-code': '2.1.284', openclaw: '2026.11.12', opencode: '0.9.1', pi: '0.14.0', 'oh-my-pi': '3.2.1', cline: '1.2.0', copilot: '1.0.8', dsh: '0.2.0', 'qwen-code': '0.5.2', antigravity: '1.6.0',
};
const writerPlans = appPlans as unknown as Record<string, Record<string, unknown>>;
const CONFIG = 'C:\\Users\\you\\.openclaw\\openclaw.json';
const fx = { installed: { ...INSTALLED } as Record<string, string>, openclawApplied: false, calls: [] as unknown[] };

const bridge = {
  detectAgentApps: async (apps: { id: string; bin: string }[]) => {
    fx.calls.push({ detect: apps.length });
    return apps.map((a) => (fx.installed[a.id]
      ? { id: a.id, installed: true, path: `C:\\fixture\\bin\\${a.bin}.exe`, version: fx.installed[a.id] }
      : { id: a.id, installed: false }));
  },
  appConfigStatus: async (app: string) => {
    if (app !== 'openclaw') {
      // The other writers: only the ones that have one answer, like the daemon.
      if (!writerPlans[app]) throw new Error(`Nekko does not set up ${app}.`);
      return { app, label: String(writerPlans[app].label), file: String(writerPlans[app].file), exists: true, actions: ['use-nekko'], applied: {}, modelServer: { running: true, models: 2 } };
    }
    return {
      app, label: 'OpenClaw', file: CONFIG, exists: true, actions: ['use-nekko', 'enable-gateway'],
      applied: fx.openclawApplied ? { 'use-nekko': { at: '2026-12-01T10:00:00Z', backup: `${CONFIG}.nekko-backup-20261201-100000`, file: CONFIG } } : {},
      modelServer: { running: true, models: 2 },
    };
  },
  appConfigPlan: async (app: string, action: string, options?: { makeDefault?: boolean }) => {
    fx.calls.push({ plan: action, options, app });
    if (app !== 'openclaw' && writerPlans[app]) return structuredClone(writerPlans[app]);
    if (action === 'use-nekko') return structuredClone(options?.makeDefault ? plans.useNekko : plans.useNekkoKeepDefault);
    if (action === 'undo:use-nekko') return plans.undoUseNekko;
    throw new Error(`no plan for ${action}`);
  },
  appConfigApply: async (_app: string, action: string, options: unknown, fingerprint: string) => {
    fx.calls.push({ apply: action, options, fingerprint });
    fx.openclawApplied = !action.startsWith('undo:');
    return { ok: true, changed: true, file: CONFIG, backup: `${CONFIG}.nekko-backup-20261201-100000` };
  },
  // Which apps can run a chat here, as `acp:apps` would answer from the daemon's table.
  acpApps: async () => acpAgentApps().map((a) => ({ id: a.id, name: a.name, installed: !!fx.installed[a.id], path: null, preview: !!a.preview, unattended: true })),
  saveProvider: async (p: { id: string }) => { fx.calls.push({ saved: p }); useStore.setState((s) => ({ providers: [...s.providers.filter((x) => x.id !== p.id), p as never] })); return useStore.getState().providers; },
  pickFolder: async () => 'C:\\Users\\you\\code\\side-project',
  createTerminal: async (opts: unknown) => { fx.calls.push({ createTerminal: opts }); return { id: 't1' }; },
  runInTerminal: async (id: string, command: string) => { fx.calls.push({ run: command, id }); },
  listTerminals: async () => [],
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return Reflect.get(t, k); if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
Object.assign(navigator, {});
Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { fx.calls.push({ copied: t }); } }, configurable: true });

const root = createRoot(document.getElementById('root')!);
const theme = (t: 'dark' | 'light') => { useStore.setState((state) => ({ settings: { ...state.settings!, theme: t, themePreset: t === 'dark' ? 'x-plum-dark' : 'x-plum-white' } })); useStore.getState().applyTheme(); };
let n = 0;
const mount = () => {
  useStore.setState({
    settings: { workspaces: [{ id: 'w1', name: 'nekko-agent', path: 'C:\\Users\\you\\code\\nekko-agent', addedAt: 1 }], providers: [], onboarded: true } as never,
    activeProjectId: 'w1',
    providers: [],
    refreshProviders: async () => {},
    openAddProvider: (kind: string) => { fx.calls.push({ openAddProvider: kind }); },
    refreshTerminals: async () => {},
    openTerminalPane: () => {},
  } as never);
  root.render(<main key={`a${n++}`} style={{ padding: 20, color: 'var(--ink)', background: 'var(--paper)', minHeight: '100vh' }}>
    <section className="models-section" aria-labelledby="t">
      <h2 id="t" className="models-section-heading"><GfBotsIcon className="h-6 w-6 shrink-0" /> Agent apps</h2>
      <AgentApps />
    </section>
  </main>);
};
// One app's dialog on its own, for the apps whose row does not offer it in this fixture's state.
const mountDialog = (app: string) => {
  useStore.setState({ settings: { workspaces: [], providers: [], onboarded: true } as never, pushToast: () => {} } as never);
  root.render(<main key={`d${n++}`} style={{ minHeight: '100vh', background: 'var(--paper)', color: 'var(--ink)' }}>
    <AppConfigDialog app={app} action="use-nekko" title={`Use Nekko in ${String(writerPlans[app].label)}`} confirm={`Write to ${String(writerPlans[app].label)}`}
      onClose={() => {}} onDone={() => {}} />
  </main>);
};
Object.assign(window, { fixture: { fx, mount, mountDialog, theme, apps: Object.keys(writerPlans) } });
