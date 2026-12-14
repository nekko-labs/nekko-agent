import './panel-slots-evidence-shell';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../apps/desktop/src/renderer/store';
import { putCachedSession } from '../apps/desktop/src/renderer/sessionCache';
import { openSettingsPage } from '../apps/desktop/src/renderer/settingsPage';
import { App } from '../apps/desktop/src/renderer/App';
import { UpdateProvider } from '../apps/desktop/src/renderer/components/UpdateBanner';
import { DEFAULT_WALL_STATE } from '../apps/desktop/src/renderer/commandWall';
import { summarizeSession } from '@nekko-agent/shared';
import { runningSessionIds } from '../apps/desktop/src/renderer/liveRuns';
import '../apps/desktop/src/renderer/styles.css';

// Nekko's catalog on the Plugins page (#4339): the From Nekko list, and the consent sheet for one of its plugins.
// The whole app, no engine: the bridge calls below answer as nekkod would.
const provider = { id: 'fixture', kind: 'openai', enabled: true, label: 'Fixture provider' };
const models = [{ id: 'fixture-model', providerId: 'fixture', name: 'Fixture model', contextWindow: 128000 }];
const parent: any = { id: 'parent', title: 'Plan the release', createdAt: 1, updatedAt: 1, providerId: 'fixture', modelId: 'fixture-model', mode: 'agent', chatType: 'multimodal', messages: [{ id: 'u', role: 'user', content: 'What is left before the release?', createdAt: 1 }, { id: 'a', role: 'assistant', content: 'Two reviews and the release notes.', createdAt: 2 }], attachments: [], queue: [] };
const records = [parent];
const listeners = new Set<any>();
const surfaces: any[] = [];
const installed = [
  { id: 'com.example.gpu', name: 'GPU kit', version: '1.0.0', level: 'mod', enabled: true, verified: false, permissions: ['hardware:read'], contentHash: 'h', fingerprint: 'f', installedAt: 0 },
  { id: 'nekko.paper', name: 'Paper', version: '1.1.0', level: 'style', enabled: true, verified: false, permissions: [], contentHash: 'h2', fingerprint: 'f2', installedAt: 0 },
];
const C = 'c'.repeat(40);
const entry = (id: string, name: string, description: string, level: string, version: string, over: any = {}) => ({
  id, source: { repo: 'nekko-labs/nekko-agent', path: `plugins/${id.slice(6)}` }, description, categories: ['themes'],
  releases: [{ version, commit: C, level, name, permissions: [] }], available: { version, level, commit: C }, ...over,
});
const catalog = { catalog: { name: 'Nekko plugins', owner: 'nekko-labs', official: true, plugins: [
  entry('nekko.dusk', 'Dusk', 'A dark theme with warm accents', 'style', '1.0.0'),
  entry('nekko.paper', 'Paper', 'A quiet light theme', 'style', '1.2.0', { installed: '1.1.0' }),
  entry('nekko.gpu-monitor', 'GPU monitor', 'A panel with your GPUs load and memory', 'mod', '0.3.0', { available: undefined, releases: [{ version: '0.3.0', commit: C, level: 'mod', name: 'GPU monitor', minimumNekko: '0.11.0', permissions: ['hardware:read'] }] }),
] }, fetchedAt: Date.now() };
const dusk = { manifest: { format: 2, kind: 'plugin', id: 'nekko.dusk', name: 'Dusk', version: '1.0.0', level: 'style', author: { name: 'Nekko Labs' }, platforms: [], permissions: [], network: { hosts: [] }, contributes: {} },
  consent: { adds: ['A theme: Dusk'], asks: [], runs: [] }, levelReasons: [], signature: { verified: false, reason: 'no SIGNATURES file' },
  connectors: [], showsLevel: true, contentHash: 'h', fingerprint: 'f', accessGrows: [], needsApproval: true, release: { version: '1.0.0', commit: C } };
const settings: any = { providers: [provider], workspaceFolders: [], workspaces: [], theme: 'light', experimental: {}, agent: {}, ui: {}, commandWall: { ...DEFAULT_WALL_STATE, root: { id: 'pane_1', kind: 'chat', refId: 'parent' }, zones: true, activeZone: 'pane_1', autoAdd: false, watermark: Date.now(), agentPanel: { show: false, orientation: 'vertical' } } };
const bridge: any = {
  getSettings: async () => useStore.getState().settings,
  listProviders: async () => [provider],
  pluginSurfaces: async () => ({ items: surfaces, slots: [], problems: [], safeMode: false }),
  listPlugins: async () => installed,
  pluginCatalog: async () => catalog,
  inspectCatalogPlugin: async () => dusk,
  getSystemStats: async () => ({ cpuPct: 23, cpuCores: 10, memUsedMB: 12288, memTotalMB: 32768 }),
  listSessionSummaries: async () => records.map(summarizeSession),
  getSession: async (id: string) => records.find((s) => s.id === id),
  listModels: async () => models,
  runningSessions: async () => runningSessionIds(),
  pendingInput: async () => ({}),
  onAgentEvent: (fn: any) => { listeners.add(fn); return () => listeners.delete(fn); },
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }),
  getGitStatus: async () => ({ repo: false }),
  updateSettings: async (p: any) => ({ ...useStore.getState().settings, ...p }),
  updateCustomizations: async (p: any) => p,
  getAppInfo: async () => ({ version: '0.0.0-evidence', platform: 'darwin', arch: 'arm64' }),
  checkForUpdates: async () => ({ status: 'up-to-date' }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('list')) return () => Promise.resolve([]); if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });
localStorage.clear();
// More open, as after a click on its head.
localStorage.setItem('nekko.railGroups', JSON.stringify({ code: false, more: true }));
useStore.setState({ view: 'command', providers: [provider], providersLoaded: true, models, activeProviderId: 'fixture', sessions: records.map(summarizeSession), terminals: [], workspaces: [], activeSessionId: 'parent', activeWorkspaceId: null, settings, settingsLoaded: true, onboardingOpen: false, pluginSurfaces: surfaces, pluginGrants: { 'com.example.gpu': ['hardware:read'] }, activeSkillsBySession: {}, prsBySession: {}, installedSkillDefs: [], contextPanelOpen: false, pushToast: (_kind: string, message: string) => { (window as any).toasts = [...((window as any).toasts ?? []), message]; return ''; } } as any);
records.forEach(putCachedSession);

// The runner drives scenes through these.
Object.assign(window, {
  evidence: {
    view: (v: string) => useStore.getState().setView(v as any),
    settings: (id: string) => openSettingsPage(id),
    theme: (t: 'light' | 'dark') => { useStore.setState({ settings: { ...useStore.getState().settings, theme: t } } as any); document.documentElement.dataset.theme = t; },
  },
});
createRoot(document.getElementById('root')!).render(<UpdateProvider><App /></UpdateProvider>);
