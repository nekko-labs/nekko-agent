import './plugin-theme-shots-shell';
import React from 'react';
import { createRoot } from 'react-dom/client';
// Esbuild aliases this to the nekko.json of the plugin whose theme is shown (see plugin-theme-shots.cjs).
import manifest from 'plugin-manifest';
import { useStore } from '../apps/desktop/src/renderer/store';
import { putCachedSession } from '../apps/desktop/src/renderer/sessionCache';
import { App } from '../apps/desktop/src/renderer/App';
import { UpdateProvider } from '../apps/desktop/src/renderer/components/UpdateBanner';
import { DEFAULT_WALL_STATE } from '../apps/desktop/src/renderer/commandWall';
import { summarizeSession } from '@nekko-agent/shared';
import { runningSessionIds } from '../apps/desktop/src/renderer/liveRuns';
import '../apps/desktop/src/renderer/styles.css';

// Catalog pictures for a theme plugin: the real Agents page with the plugin's theme applied the way
// the app applies it (plugins:contributions -> setPluginThemePresets -> "From plugins"). No engine:
// the bridge calls below answer as nekkod would. `?theme=<theme id>` picks the theme.
const themeId = new URLSearchParams(location.search).get('theme') ?? manifest.contributes.themes[0].id;
const from = { plugin: manifest.id, name: manifest.name, version: manifest.version, level: 'style', verified: true };
const items = manifest.contributes.themes.map((t: any) => ({ kind: 'theme', id: `${manifest.id}:${t.id}`, part: t.id, detail: t, from }));
const mode = manifest.contributes.themes.find((t: any) => t.id === themeId).mode;

const provider = { id: 'anthropic', kind: 'anthropic', enabled: true, label: 'Anthropic', baseUrl: '', apiKey: 'sk-ant-evidence' };
const models = [{ id: 'claude-sonnet-4-5', providerId: 'anthropic', name: 'Claude Sonnet', contextWindow: 128000, effort: { levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }], default: 'medium' } }];
const answer = [
  'The retry loop never backs off, so a flaky upstream gets hit at full speed. I added exponential backoff with jitter and a cap:',
  '',
  '```ts',
  'export async function withRetry<T>(run: () => Promise<T>, tries = 5): Promise<T> {',
  '  for (let attempt = 0; ; attempt++) {',
  '    try {',
  '      return await run();',
  '    } catch (error) {',
  '      if (attempt + 1 >= tries) throw error;',
  '      const wait = Math.min(30_000, 250 * 2 ** attempt) * (0.5 + Math.random() / 2);',
  '      await new Promise((resolve) => setTimeout(resolve, wait));',
  '    }',
  '  }',
  '}',
  '```',
  '',
  '- The wait doubles each time, up to 30 seconds.',
  '- Jitter keeps many clients from retrying together.',
  '- The last error is thrown once the tries run out.',
].join('\n');
const mk = (id: string, title: string, ask: string, reply: string): any => ({ id, title, createdAt: 1, updatedAt: 1, providerId: 'anthropic', modelId: 'claude-sonnet-4-5', mode: 'agent', chatType: 'multimodal', messages: [{ id: `${id}u`, role: 'user', content: ask, createdAt: 1 }, { id: `${id}a`, role: 'assistant', content: reply, createdAt: 2 }], attachments: [], queue: [] });
const records = [
  mk('main', 'Back off failed requests', 'Requests to the sync service fail in bursts. Can you make the client retry more politely?', answer),
  mk('b', 'Fix the flaky upload test', 'The upload test fails one run in ten.', 'It races the temp folder cleanup. I wait for the cleanup now.'),
  mk('c', 'Summarise last week\'s changes', 'What changed in the engine last week?', 'Three areas: plugins, the memory recall and the release scripts.'),
  mk('d', 'Rename the settings module', 'Rename settings to preferences.', 'Done: 14 files changed, tests pass.'),
];
const settings: any = { providers: [provider], workspaceFolders: [], workspaces: [], mascotEnabled: false, theme: mode, themePreset: `${manifest.id}:${themeId}`, experimental: {}, agent: {}, ui: {}, commandWall: { ...DEFAULT_WALL_STATE, root: { id: 'pane_1', kind: 'chat', refId: 'main' }, zones: true, activeZone: 'pane_1', layout: { ...DEFAULT_WALL_STATE.layout, mode: 'grid' }, autoAdd: false, watermark: Date.now(), dock: { ...DEFAULT_WALL_STATE.dock, show: true, simpleShow: true }, agentPanel: { show: false, orientation: 'vertical' } } };
const listeners = new Set<any>();
// Seven days of plausible use, ending today (UTC, as the Budget and Utilization monitors count).
const daily = () => [...Array(8)].map((_, i) => {
  const d = new Date(Date.now() - (7 - i) * 86400_000).toISOString().slice(0, 10);
  const input = [310, 540, 420, 180, 690, 460, 380, 250][i] * 1000;
  return { date: d, input, output: Math.round(input / 6), cost: Math.round(input / 6000) / 100 + 0.4 };
});
const bridge: any = {
  getSettings: async () => useStore.getState().settings,
  listProviders: async () => [provider],
  pluginContributions: async () => ({ items, problems: [], safeMode: false }),
  pluginSurfaces: async () => ({ items: [], slots: [], problems: [], safeMode: false }),
  listPlugins: async () => [],
  getLimits: async () => ({ planType: 'pro', creditsState: 'disabled', windows: [
    { id: 'session', label: 'Session (5h)', scope: 'session', usedPercent: 34, resetAt: Date.now() + 2.6 * 3600_000, status: 'allowed' },
    { id: 'weekly', label: 'Weekly', scope: 'weekly', usedPercent: 21, resetAt: Date.now() + 4.2 * 86400_000, status: 'allowed' }] }),
  getUsageSummary: async () => ({ totalInput: 6_200_000, totalOutput: 1_100_000, totalCost: 18.4, byModel: { 'claude-sonnet-4-5': { input: 6_200_000, output: 1_100_000, cost: 18.4 } }, byProvider: { anthropic: { input: 6_200_000, output: 1_100_000 } }, bySession: {}, bySessionCost: {}, daily: daily() }),
  getGpuStats: async () => ({ source: 'ioreg', unified: true, totalMB: 32768, usedMB: 12288, freeMB: 20480, devices: [{ name: 'Apple M3 Pro', memoryTotalMB: 32768, memoryUsedMB: 12288, memoryFreeMB: 20480, utilizationPct: 18 }] }),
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
useStore.setState({ view: 'command', providers: [provider], providersLoaded: true, models, activeProviderId: 'anthropic', sessions: records.map(summarizeSession), terminals: [], workspaces: [], activeSessionId: 'main', activeWorkspaceId: null, settings, settingsLoaded: true, onboardingOpen: false, pluginSurfaces: [], activeSkillsBySession: {}, prsBySession: {}, installedSkillDefs: [], contextPanelOpen: false, pushToast: () => '' } as any);
records.forEach(putCachedSession);
void useStore.getState().loadPluginThemes();
createRoot(document.getElementById('root')!).render(<UpdateProvider><App /></UpdateProvider>);
