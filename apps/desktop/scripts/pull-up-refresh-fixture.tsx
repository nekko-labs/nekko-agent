import './wall-polish-chrome';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { putCachedSession } from '../src/renderer/sessionCache';
import { ChatPane } from '../src/renderer/components/ChatPane';
import '../src/renderer/styles.css';

// Synthetic records only. This fixture never connects to a host or daemon.
// A chat whose reads the sandbox can count, slow down and fail.
const provider = { id: 'fixture', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', enabled: true, label: 'Fixture provider', auth: 'subscription', tokenKey: 'fixture' };
const models = [{ id: 'fixture-model', providerId: 'fixture', name: 'Fixture model', contextWindow: 128000 }];
const at = Date.now() - 3_600_000;
const TALK = [
  ['Why does the reconnect banner only show once?', 'The banner reads the socket state once, when the chat opens, so it never hears about the second drop.'],
  ['Fix it, and check the tablet layout too', 'Done. It now follows the connection itself, so it shows on every drop and leaves when the computer is back.'],
  ['And the tests?', 'All 14 connection tests pass, and the tablet layout keeps the banner clear of the title.'],
  ['Group the release notes by area and drop the duplicates', '14 notes in 4 areas: Chat, Phone, Models and Settings. I removed 3 duplicates and kept the clearer wording of each.'],
];
/** A long reply, as real ones are: lists, code and a table to draw again. */
const LONG = `\n\n## What changed\n\n${Array.from({ length: 8 }, (_, i) => `- **Part ${i + 1}** follows the \`connection\` itself, so it shows on every drop`).join('\n')}\n\n\`\`\`ts\n${Array.from({ length: 24 }, (_, i) => `export const step${i} = (state: Banner) => ({ ...state, seen: ${i}, open: state.open && !state.closed });`).join('\n')}\n\`\`\`\n\n| Area | Notes |\n| --- | --- |\n| Chat | 6 |\n| Phone | 5 |\n\nThe banner leaves when the computer is back.`;
const messages = (turns: number, heavy: boolean) => Array.from({ length: turns }, (_, i) => TALK[i % TALK.length]).map(([q, a]) => [q, heavy ? a + LONG : a]).flatMap(([q, a], i) => [
  { id: `u${i}`, role: 'user', content: q, createdAt: at + i * 60_000 },
  { id: `a${i}`, role: 'assistant', content: a, createdAt: at + i * 60_000 + 9_000 },
]);
const read = { count: 0, delay: 900, fail: false };
let record: any;
const bridge: any = {
  getSession: async () => {
    read.count++;
    await new Promise((done) => setTimeout(done, read.delay));
    if (read.fail) throw new Error('unreachable');
    return structuredClone(record); // as a read over the bridge does: every object is new
  },
  listModels: async () => models, listSessionSummaries: async () => [], listTerminals: async () => [],
  getUsageSummary: async () => ({ totalInput: 0, totalOutput: 0, totalCost: 0, byModel: {}, byProvider: {}, bySession: {}, bySessionCost: {}, daily: [] }),
  pendingInput: async () => ({}), runningSessions: async () => [], listTasks: async () => [], listShells: async () => [], listChanges: async () => [], listFiles: async () => [],
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }), getGitStatus: async () => ({ repo: false }),
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'win32' }), getUpdateInfo: async () => null,
  listTools: async () => [], getMcpStatus: async () => [], listSkills: async () => [], getLimitsProblem: async () => null, getLimits: async () => null,
  nextAgentWatchAt: async () => null,
  updateSettings: async (patch: any) => ({ ...useStore.getState().settings, ...patch }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(target, key: string) { if (key in target) return target[key]; if (key.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

function Fixture() {
  const [epoch, setEpoch] = useState(0);
  const [board, setBoard] = useState(false);
  const reset = ({ turns = 12, theme = 'dark', cat = true, board = false, heavy = false }: { turns?: number; theme?: string; cat?: boolean; board?: boolean; heavy?: boolean } = {}) => {
    setBoard(board);
    record = { id: 'alpha', title: 'Reconnect banner', createdAt: at, updatedAt: at, providerId: 'fixture', modelId: 'fixture-model', mode: 'agent', chatType: 'multimodal', messages: messages(turns, heavy), attachments: [], queuedPrompts: [] };
    localStorage.clear();
    document.documentElement.dataset.theme = theme;
    Object.assign(read, { delay: 900, fail: false });
    useStore.setState({ view: 'command', providers: [provider], models, activeProviderId: 'fixture', sessions: [], terminals: [], workspaces: [], activeWorkspaceId: null, activeSessionId: 'alpha', activeProjectId: null, settings: { providers: [provider], workspaceFolders: [], workspaces: [], theme, mascotEnabled: cat, experimental: {}, agent: {}, ui: {} }, activeSkillsBySession: {}, prsBySession: {}, installedSkillDefs: [], contextPanelOpen: false, planRailOpen: false } as any);
    putCachedSession(record);
    setEpoch((e) => e + 1);
  };
  Object.assign(window, { integration: { reset, read, refresh: () => window.dispatchEvent(new CustomEvent('nekko:refresh-chat', { detail: { sessionId: 'alpha' } })) } });
  React.useEffect(() => reset(), []);
  return <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }} className="bg-paper" key={epoch}>
    <main style={{ flex: 1, minHeight: 0 }}><ChatPane sessionId="alpha" commandCenter={board} /></main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
