import './wall-polish-chrome';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { putCachedSession } from '../src/renderer/sessionCache';
import { clearLiveRun } from '../src/renderer/liveRuns';
import { ChatPane } from '../src/renderer/components/ChatPane';
import '../src/renderer/styles.css';

// Synthetic records only. This fixture never connects to a host or daemon.
//
// A chat as it opens after a restart: the last turn failed right after a tool
// finished, so the transcript itself looks finished and only `turnFailure`
// says otherwise.
const provider = { id: 'fixture', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', enabled: true, label: 'Fixture provider', auth: 'subscription' };
const models = [{ id: 'fixture-model', providerId: 'fixture', name: 'Fixture model', contextWindow: 128000 }, { id: 'other-model', providerId: 'fixture', name: 'Other model', contextWindow: 128000 }];
const at = Date.UTC(2026, 10, 4, 15, 0);
const FAILURE = "You've hit your usage limit.";
const EXPIRED = 'chatgpt 401: { "error": { "message": "Provided authentication token is expired. Please try signing in again.", "type": "invalid_request_error", "code": "token_expired", "param": null }, "status": 401 }';
const chatgpt = { ...provider, kind: 'chatgpt', baseUrl: 'https://chatgpt.com/backend-api/codex', label: 'ChatGPT', tokenKey: 'fixture-token' };
const openaiKey = { ...provider, kind: 'openai', baseUrl: 'https://api.openai.com/v1', label: 'OpenAI', auth: 'key' };
// What the harness says for Claude Code's authentication_failed (crates/nekko-harness/src/map.rs).
const SIGNED_OUT = 'Claude Code is not signed in. Open a terminal, run `claude` and sign in with /login, then send your message again.';
const claudeCode = { ...provider, kind: 'claude-code', baseUrl: '', label: 'Claude subscription', auth: undefined, claudeCode: { account: 'work' } };
// Claude Code's login as the fake status reads it; `claudeLogin()` signs it in.
let claudeLoggedIn = false;

function makeSession(afterMessageId: string) {
  const call = { id: 'c1', name: 'grep', input: { pattern: 'swipe' } };
  return {
    id: 'alpha', title: 'Failed reply fixture', createdAt: at, updatedAt: at, providerId: 'fixture', modelId: 'fixture-model', mode: 'agent',
    messages: [
      { id: 'u1', role: 'user', content: 'Why does dragging left still swipe?', createdAt: at },
      { id: 'a1', role: 'assistant', content: 'Checking both builds.', createdAt: at + 1000, toolCalls: [call] },
      { id: 't1', role: 'tool', content: '', createdAt: at + 2000, toolResult: { toolCallId: call.id, output: 'timestampSwipe.ts' } },
    ],
    turnFailure: { message: FAILURE, afterMessageId },
  };
}

let record: any = makeSession('t1');
const calls: any[] = [];
let compactResult = 'ok';
let refuseSend = false;
let refuseProbe = false;
let releaseCompaction: (() => void) | null = null;
let pendingSend: Promise<void> | null = null;
let releaseSend: (() => void) | null = null;
function recoveryRecord() {
  const s = makeSession('t1');
  return { ...s, turnFailure: { ...s.turnFailure, message: 'Stopped' }, messages: [
    { id: 'older-u', role: 'user', content: 'Compare swipe gestures in both builds.', createdAt: at - 4000 },
    { id: 'older-a', role: 'assistant', content: 'I found a difference in the gesture thresholds.', createdAt: at - 3000 },
    { id: 'recent-u', role: 'user', content: 'Check the left swipe next.', createdAt: at - 2000 },
    { id: 'recent-a', role: 'assistant', content: 'Both builds are open.', createdAt: at - 1000 },
    ...s.messages,
  ] };
}
const bridge: any = {
  getSession: async () => record, listModels: async () => models, listSessionSummaries: async () => [], listTerminals: async () => [],
  getUsageSummary: async () => ({ totalInput: 0, totalOutput: 0, totalCost: 0, byModel: {}, byProvider: {}, bySession: {}, bySessionCost: {}, daily: [] }),
  pendingInput: async () => ({}), runningSessions: async () => { if (refuseProbe) throw new Error('Unavailable'); return []; }, listTasks: async () => [], listShells: async () => [], listChanges: async () => [], listFiles: async () => [],
  previewContext: async () => ({ items: [], totalTokens: 0, budget: 128000 }), getGitStatus: async () => ({ repo: false }),
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'win32' }), getUpdateInfo: async () => null,
  listTools: async () => [], getMcpStatus: async () => [], listSkills: async () => [], getLimitsProblem: async () => null, getLimits: async () => null,
  nextAgentWatchAt: async () => null,
  updateSettings: async (patch: any) => { calls.push({ settings: patch }); return { ...useStore.getState().settings, ...patch }; },
  setSessionOptions: async (id: string, patch: any) => { calls.push({ id, patch }); record = { ...record, ...patch }; return record; },
  getClaudeCodeStatus: async (providerId: string, account?: string) => {
    calls.push({ status: [providerId, account] });
    return claudeLoggedIn
      ? { installed: true, version: '2.1.333', loggedIn: true, auth: 'subscription', email: 'philip@example.com', subscriptionType: 'max' }
      : { installed: true, version: '2.1.333', loggedIn: false };
  },
  compactSession: async (...args: unknown[]) => {
    calls.push({ compact: args });
    const before = record;
    await new Promise<void>(resolve => { releaseCompaction = resolve; });
    if (compactResult === 'error') throw new Error('Fixture summary failed.');
    if (compactResult === 'wrong-chat') return { ...before, id: 'other' };
    if (compactResult === 'unchanged') return before;
    const marker = { id: 'compact-1', role: 'assistant', content: 'Earlier gesture comparisons found a threshold difference.', createdAt: at - 3000, compaction: { summarized: 2 } };
    const landed = { ...before, updatedAt: at + 5000, messages: [...before.messages.slice(0, 2), marker, ...before.messages.slice(2)] };
    if (compactResult === 'moved') { record = { ...landed, modelId: 'other-model' }; return landed; }
    record = landed;
    return landed;
  },
  sendChat: async (opts: any) => { calls.push({ sendChat: opts }); if (refuseSend) throw new Error('Fixture send failed.'); await pendingSend; },
  queuePrompt: async (id: string, payload: unknown) => {
    calls.push({ queuePrompt: [id, payload] });
    record = { ...record, queue: [...(record.queue ?? []), payload] };
    return record;
  },
  truncateSession: async (id: string, messageId: string) => { calls.push({ truncate: [id, messageId] }); return record; },
  createTerminal: async (opts: any) => { calls.push({ createTerminal: opts }); return { id: 'term-signin', title: opts.title, cwd: '', shell: 'fixture', status: 'running' }; },
  runInTerminal: async (id: string, command: string) => { calls.push({ runInTerminal: [id, command] }); },
};
Object.assign(window, { nekko: new Proxy(bridge, { get(target, key: string) { if (key in target) return target[key]; if (key.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

function Fixture() {
  const [epoch, setEpoch] = useState(0);
  /** A fresh pane on `next`, the way a chat opens after a restart. */
  const open = (next: any, active: any = provider) => {
    clearLiveRun('alpha');
    record = next;
    calls.length = 0;
    compactResult = 'ok';
    refuseSend = refuseProbe = false;
    releaseCompaction = null;
    releaseSend?.();
    releaseSend = null;
    pendingSend = null;
    localStorage.clear();
    useStore.setState({ view: 'chat', providers: [active], models, activeProviderId: 'fixture', sessions: [], terminals: [], workspaces: [], activeWorkspaceId: null, activeSessionId: 'alpha', activeProjectId: null, settings: { providers: [active], workspaces: [] } } as never);
    putCachedSession(record);
    setEpoch(e => e + 1);
  };
  Object.assign(window, { integration: {
    recovery: (mode: string, kind?: string) => {
      const s = recoveryRecord();
      open({ ...s, ...(mode === 'incognito' ? { incognito: true } : {}), ...(mode === 'archived' ? { archivedAt: at } : {}) }, kind ? { ...provider, kind } : provider);
    },
    resolveCompaction: (result: string) => { compactResult = result; releaseCompaction?.(); },
    holdSend: () => { pendingSend = new Promise<void>(resolve => { releaseSend = resolve; }); },
    finishSend: () => releaseSend?.(),
    refuseSend: () => { refuseSend = true; },
    refuseProbe: () => { refuseProbe = true; },
    failed: () => open(makeSession('t1')),
    movedOn: () => { const s = makeSession('t1'); open({ ...s, messages: [...s.messages, { id: 'a2', role: 'assistant', content: 'Both builds are checked.', createdAt: at + 3000 }] }); },
    stopped: () => { const s = makeSession('t1'); open({ ...s, turnFailure: { ...s.turnFailure, message: 'Stopped' } }); },
    // What choosing a model or another option in the composer does once it is saved.
    choose: (patch: any) => { record = { ...record, ...patch }; window.dispatchEvent(new CustomEvent('nekko-session-brain', { detail: { id: 'alpha', session: record } })); },
    // Stopped before `turnFailure` recorded a Stop: only the transcript's end tells.
    cutOff: () => { const { turnFailure: _, ...s } = makeSession('t1'); open(s); },
    running: () => { const { turnFailure: _, ...s } = makeSession('t1'); open({ ...s, activeRun: { startedAt: at } }); },
    // A refused sign-in: a subscription signs in again in place, a key goes to Models.
    expired: () => { const s = makeSession('t1'); open({ ...s, turnFailure: { ...s.turnFailure, message: EXPIRED } }, chatgpt); },
    // Claude Code signed out (#3782): Sign in again runs its login in a terminal under the notice.
    claudeSignedOut: () => { claudeLoggedIn = false; const s = makeSession('t1'); open({ ...s, providerId: 'fixture', turnFailure: { ...s.turnFailure, message: SIGNED_OUT } }, claudeCode); },
    claudeLogin: () => { claudeLoggedIn = true; },
    badKey: () => { const s = makeSession('t1'); open({ ...s, turnFailure: { ...s.turnFailure, message: 'openai 401: Incorrect API key provided (invalid_api_key)' } }, openaiKey); },
    // A Claude subscription chat with no folder never starts (#5848): the notice leads with adding one.
    noFolder: () => { const s = makeSession('t1'); open({ ...s, messages: s.messages.slice(0, 1), turnFailure: { message: 'A Claude subscription chat needs a workspace folder to run in.', afterMessageId: 'u1' } }, claudeCode); },
    view: () => useStore.getState().view,
    reopen: () => open(record),
    calls: () => calls,
  } });
  React.useEffect(() => open(makeSession('t1')), []);
  return <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }} className="bg-paper" key={epoch}>
    <main style={{ flex: 1, minHeight: 0 }}><ChatPane sessionId="alpha" /></main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
