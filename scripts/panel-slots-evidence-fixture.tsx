import './panel-slots-evidence-shell';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../apps/desktop/src/renderer/store';
import { putCachedSession } from '../apps/desktop/src/renderer/sessionCache';
import { takePlacements } from '../apps/desktop/src/renderer/placements';
import { openSettingsPage } from '../apps/desktop/src/renderer/settingsPage';
import { App } from '../apps/desktop/src/renderer/App';
import { UpdateProvider } from '../apps/desktop/src/renderer/components/UpdateBanner';
import { DEFAULT_WALL_STATE } from '../apps/desktop/src/renderer/commandWall';
import { summarizeSession } from '@nekko-agent/shared';
import { runningSessionIds } from '../apps/desktop/src/renderer/liveRuns';
import '../apps/desktop/src/renderer/styles.css';

// Plugin panel slots (#4336): a plugin's page in the rail, its monitor in the
// Monitors dock, under the chat and in Settings, and Effort moved to the title
// bar. The whole app, no engine: the bridge calls below answer as nekkod would.
const provider = { id: 'fixture', kind: 'openai', enabled: true, label: 'Fixture provider' };
const models = [{ id: 'fixture-model', providerId: 'fixture', name: 'Fixture model', contextWindow: 128000, effort: { levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }], default: 'medium' } }];
const parent: any = { id: 'parent', title: 'Check the GPU cluster', createdAt: 1, updatedAt: 1, providerId: 'fixture', modelId: 'fixture-model', mode: 'agent', chatType: 'multimodal', messages: [{ id: 'u', role: 'user', content: 'How busy are the GPUs?', createdAt: 1 }, { id: 'a', role: 'assistant', content: 'All four are under 40% load.', createdAt: 2 }], attachments: [], queue: [] };
const records = [parent];
const listeners = new Set<any>();
const from = { plugin: 'com.example.gpu', name: 'GPU kit', version: '1.0.0', level: 'mod', verified: false };
const page = { id: 'com.example.gpu:page', kind: 'panel', label: 'GPU', slots: ['main', 'board.pane'], platforms: ['desktop'], entry: 'panel.html', from };
const temps = { id: 'com.example.gpu:temps', kind: 'panel', label: 'Temperatures', slots: ['chat.footer', 'settings.section', 'board.pane'], platforms: ['desktop'], entry: 'temps.html', from };
const load = { id: 'com.example.gpu:load', kind: 'monitor', label: 'GPU load', slots: ['dock.monitors'], platforms: ['desktop'], entry: 'temps.html', from };
const installed = [{ id: 'com.example.gpu', name: 'GPU kit', version: '1.0.0', level: 'mod', enabled: true, verified: false, permissions: ['chats:read', 'hardware:read'], contentHash: 'h', fingerprint: 'f', installedAt: 0 }];
const settings: any = { providers: [provider], workspaceFolders: [], workspaces: [], theme: 'light', experimental: {}, agent: {}, ui: {}, commandWall: { ...DEFAULT_WALL_STATE, root: { id: 'pane_1', kind: 'chat', refId: 'parent' }, zones: true, activeZone: 'pane_1', layout: { ...DEFAULT_WALL_STATE.layout, mode: 'grid' }, autoAdd: false, watermark: Date.now(), dock: { ...DEFAULT_WALL_STATE.dock, show: true, simpleShow: true }, agentPanel: { show: false, orientation: 'vertical' } } };
const bridge: any = {
  getSettings: async () => useStore.getState().settings,
  listProviders: async () => [provider],
  pluginSurfaces: async () => ({ items: [page, temps, load], slots: [], problems: [], safeMode: false }),
  listPlugins: async () => installed,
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
useStore.setState({ view: 'command', providers: [provider], providersLoaded: true, models, activeProviderId: 'fixture', sessions: records.map(summarizeSession), terminals: [], workspaces: [], activeSessionId: 'parent', activeWorkspaceId: null, settings, settingsLoaded: true, onboardingOpen: false, pluginSurfaces: [page, temps, load], pluginGrants: { 'com.example.gpu': ['chats:read', 'hardware:read'] }, activeSkillBySession: {}, prsBySession: {}, installedSkillDefs: [], contextPanelOpen: false, pushToast: () => {} } as any);
records.forEach(putCachedSession);

// The runner drives scenes through these.
Object.assign(window, {
  evidence: {
    place: (p: Record<string, string>) => takePlacements(p),
    view: (v: string) => useStore.getState().setView(v as any),
    page: (id: string | null) => useStore.getState().setPluginPage(id),
    settings: (id: string) => openSettingsPage(id),
    theme: (t: 'light' | 'dark') => { useStore.setState({ settings: { ...useStore.getState().settings, theme: t } } as any); document.documentElement.dataset.theme = t; },
  },
});
createRoot(document.getElementById('root')!).render(<UpdateProvider><App /></UpdateProvider>);
