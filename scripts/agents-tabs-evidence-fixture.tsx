import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { summarizeSession } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { putCachedSession } from '../apps/desktop/src/renderer/sessionCache';
import { CommandCenterView } from '../apps/desktop/src/renderer/views/CommandCenterView';
import { DEFAULT_WALL_STATE } from '../apps/desktop/src/renderer/commandWall';
import { takeAgentsView } from '../apps/desktop/src/renderer/agentsView';
import '../apps/desktop/src/renderer/styles.css';

// Synthetic records only: no host, daemon, network or user data.
const provider = { id: 'fixture', kind: 'openai', enabled: true, label: 'Fixture provider', auth: 'subscription', tokenKey: 'fixture' };
const models = [{ id: 'fixture-model', providerId: 'fixture', name: 'Fixture model', contextWindow: 128000 }];
const t0 = Date.now();
const msg = (id: string, role: 'user' | 'assistant', content: string) => ({ id, role, content, createdAt: t0 });
const chat = (id: string, title: string, messages: any[], age: number) => ({
  id, title, createdAt: t0 - age, updatedAt: t0 - age, providerId: 'fixture', modelId: 'fixture-model', mode: 'agent', chatType: 'multimodal', attachments: [], queuedPrompts: [], messages,
});
const records = [
  chat('s1', 'back-off-failed-requests', [msg('m1', 'user', 'Requests to the sync service fail in bursts. Can you make the client retry more politely?'), msg('m2', 'assistant', 'The retry loop never backs off, so a flaky upstream gets hit at full speed. I am adding exponential backoff with jitter and a cap, then running the tests.')], 5000),
  chat('s2', 'add-metrics', [msg('m3', 'user', 'Add request metrics to the sync client.'), msg('m4', 'assistant', 'Which metrics backend should I use: Prometheus or StatsD?')], 4000),
  chat('s3', 'fix-flaky-test', [msg('m5', 'user', 'The reconnect test fails one run in ten.'), msg('m6', 'assistant', 'Fixed: the test waited on a timer instead of the reconnect event. It now passes 200 runs in a row.')], 3000),
  chat('s4', 'tidy-docs', [msg('m7', 'user', 'Tidy the README install section.'), msg('m8', 'assistant', 'Done. The install steps are now one list.')], 2000),
];
const bridge: any = {
  listSessionSummaries: async () => records.map(summarizeSession), listTerminals: async () => [],
  getSession: async (id: string) => records.find((s) => s.id === id), listModels: async () => models,
  getUsageSummary: async () => null,
  pendingInput: async () => ({ s2: { sessionId: 's2', question: { callId: 'c1', askedAt: Date.now(), questions: [{ id: 'q1', header: 'Backend', question: 'Which metrics backend should I use?', options: [{ label: 'Prometheus', description: 'Pull-based' }, { label: 'StatsD', description: 'Push-based' }] }] } } }),
  runningSessions: async () => ['s1'],
  listTasks: async () => [], listShells: async () => [], listChanges: async () => [], listFiles: async () => [],
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }), getGitStatus: async () => ({ repo: false }),
  getLimits: async () => null, updateSettings: async (patch: any) => ({ ...useStore.getState().settings, ...patch }),
  updateCustomizations: async (patch: any) => ({ agentsView: patch.agentsView }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

const pane = (refId: string, i: number) => ({ id: `pane-${refId}`, kind: 'chat', refId, zone: `Zone ${i + 1}`, tint: i });
const wall = {
  ...DEFAULT_WALL_STATE, layout: { ...DEFAULT_WALL_STATE.layout, mode: 'grid' }, zones: true, zonesIntro: true, autoAdd: false, watermark: Date.now(), hero: 's1', activeZone: 'pane-s1',
  dock: { ...DEFAULT_WALL_STATE.dock, show: false },
  root: { id: 'split-1', dir: 'row', sizes: [0.34, 0.33, 0.33], children: ['s1', 's2', 's3'].map(pane) },
};

function Fixture() {
  const [epoch, setEpoch] = useState(0);
  React.useEffect(() => {
    localStorage.clear(); localStorage.setItem('nekko.chatMode', 'expert');
    records.forEach((r) => putCachedSession(r as any));
    useStore.setState({ toasts: [], paletteOpen: false, findSeed: null, focusRequest: null, view: 'command', providers: [provider], models, activeProviderId: 'fixture', sessions: records.map(summarizeSession), terminals: [], workspaces: [], activeWorkspaceId: null, activeSessionId: null, activeProjectId: null, settings: { providers: [provider], workspaceFolders: [], workspaces: [], theme: 'light', firstPromptIntroSeen: true, experimental: {}, agent: {}, ui: {}, commandWall: wall }, activeSkillsBySession: {}, prsBySession: {}, installedSkillDefs: [], contextPanelOpen: false, planRailOpen: false } as any);
    setEpoch((e) => e + 1);
  }, []);
  Object.assign(window, { __view: (v: 'board' | 'tabs') => takeAgentsView(v), __state: () => useStore.getState().settings?.commandWall });
  return <main style={{ height: '100vh' }} key={epoch}><CommandCenterView /></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
