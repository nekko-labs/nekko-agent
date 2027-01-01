import './wall-polish-chrome';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_RUNNER_SETTINGS } from '@nekko-agent/shared';
import { useStore } from '../src/renderer/store';
import { FleetView } from '../src/renderer/views/FleetView';
import { WorkflowsView } from '../src/renderer/views/WorkflowsView';
import { useFlowScope } from '../src/renderer/components/flow/flowScope';
import '../src/renderer/styles.css';

// Synthetic records only: example names and addresses, no host, daemon, account or model.
const NOW = Date.now(), MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const S = (id: string, name: string, kind: string, run: string, extra: object = {}) => ({ id, name, kind, run, ...extra });
const wf = (id: string, name: string, triggers: object[], steps: object[], extra: object = {}) => ({
  id, name, category: 'Work', enabled: true, createdAt: NOW - 9 * DAY, updatedAt: NOW - 9 * DAY, runCount: 6, lastRunAt: NOW - 5 * HOUR, lastStatus: 'success', toolAccess: 'workspace',
  triggers: triggers.map((t, i) => ({ id: `${id}-t${i}`, ...t })), steps, ...extra,
});
const report = wf('report', 'Monthly report', [{ kind: 'schedule', cron: '7 9 * * *' }], [
  S('check', 'Check against the brief', 'prompt', 'Read the brief in Projects and check that every figure in the report is in it.'),
  S('draft', 'Write the email', 'action', 'gmail.createDraft', { params: { to: 'accounts@example.com', subject: 'Monthly report', body: '{{steps.check.output}}' } }),
  S('ask', 'Review and send', 'approve', '{{steps.check.output}}'),
], { lastStatus: 'failure', lastRunAt: NOW - 6 * HOUR, nextRunAt: NOW + 15 * HOUR });
const mail = wf('mail', 'Morning mail', [{ kind: 'schedule', cron: '0 8 * * 1-5' }], [
  S('read', 'Read new mail', 'prompt', 'Say who is waiting for an answer, most urgent first.'), S('tell', 'Post the summary', 'action', 'slack.postMessage', { params: { channel: '#studio', text: '{{steps.read.output}}' } }),
], { nextRunAt: NOW + 14 * HOUR });
const bugs = wf('bugs', 'File new bug reports', [{ kind: 'connector', connector: 'gmail', event: 'message' }], [
  S('is', 'Is it a bug?', 'prompt', 'Decide whether this message reports a bug.'), S('ok', 'Confirm before filing', 'approve', '{{steps.is.output}}'), S('file', 'Create an issue', 'action', 'linear.createIssue', { params: { title: '{{steps.is.output}}' } }),
], { lastRunAt: NOW - HOUR });
const checks = wf('checks', 'Pull request checks', [{ kind: 'connector', connector: 'github', event: 'pr_opened', repo: 'studio/site' }], [
  S('test', 'Build and run the tests', 'shell', 'npm test'), S('why', 'Explain any failure', 'prompt', 'Explain why each test failed.'), S('say', 'Comment on the pull request', 'action', 'github.commentPR', { params: { body: '{{steps.why.output}}' } }),
], { lastStatus: 'running', lastRunAt: NOW - 40_000 });
const checked = `Six pull requests are open in studio/site.

Needs you
#214 Checkout: keep the address on a failed payment. Approved, but its tests failed twice at "keeps the address". The change drops the saved form before the retry.
#209 Search: faster results. Waits for your review since Monday.

Moving
#216 and #217 passed every check and merge by themselves today.
#211 has a conflict in routes.ts. Its author was told yesterday.

Nothing to do
#198 is a draft.`;
const prs = wf('prs', 'Daily PR check', [{ kind: 'schedule', cron: '30 8 * * 1-5' }], [
  S('list', 'List open pull requests', 'shell', 'gh pr list --repo studio/site --state open --json number,title,author,reviewDecision,statusCheckRollup,mergeable'),
  S('read', 'Check each one', 'prompt', 'For each open pull request in {{steps.list.output}}:\n\n1. Say whether its checks pass. When one failed, read the log and name the cause in one sentence.\n2. Say who it waits for: me, its author or nobody.\n3. Say whether it has a conflict.\n\nPut the ones that need me first. Leave out what nobody has to act on, apart from one line at the end.', { retries: 1, timeoutSec: 900 }),
  S('post', 'Post the summary', 'action', 'slack.postMessage', { params: { channel: '#studio', text: '{{steps.read.output}}' } }),
], { nextRunAt: NOW + 13 * HOUR, modelId: 'big', providerId: 'cloud', toolAccess: 'read' });
const runs = [
  { id: 'r3', workflowId: 'prs', status: 'success', triggerKind: 'schedule', startedAt: NOW - 5 * HOUR, endedAt: NOW - 5 * HOUR + 96_000, steps: [
    { stepId: 'list', status: 'success', attempt: 1, startedAt: NOW - 5 * HOUR, endedAt: NOW - 5 * HOUR + 2000, output: '6 pull requests' },
    { stepId: 'read', status: 'success', attempt: 1, startedAt: NOW - 5 * HOUR + 2000, endedAt: NOW - 5 * HOUR + 95_000, output: checked, sessionId: 'pr-chat' },
    { stepId: 'post', status: 'success', attempt: 1, startedAt: NOW - 5 * HOUR + 95_000, endedAt: NOW - 5 * HOUR + 96_000, output: 'Posted to #studio' }] },
  { id: 'r1', workflowId: 'report', status: 'failure', triggerKind: 'schedule', startedAt: NOW - 6 * HOUR, endedAt: NOW - 6 * HOUR + 9000, steps: [{ stepId: 'check', status: 'failure', attempt: 1, startedAt: NOW - 6 * HOUR, error: 'The brief is not in Projects any more: brief.pdf' }] },
  { id: 'r2', workflowId: 'checks', status: 'running', triggerKind: 'connector', triggerLabel: 'PR #12 opened', startedAt: NOW - 40_000, steps: [{ stepId: 'test', status: 'running', attempt: 1, startedAt: NOW - 40_000 }] },
];
let snapshot = { workflows: [prs, report, mail, bugs, checks] as any[], runs: runs as any[] };
const listed = (id: string, name: string, shape: string[], extra: object = {}) => ({ id, name, category: 'Work', enabled: true, lastRunAt: NOW - 20 * HOUR, lastStatus: 'success', runCount: 3, stepCount: shape.length, shape, ...extra });
const remote: Record<string, any[]> = {
  laptop: [
    listed('l1', 'Weekly calendar brief', ['start:schedule', 'action:gcal', 'prompt', 'action:gmail'], { nextRunAt: NOW + 3 * DAY }),
    listed('l2', 'File scanned receipts', ['start:schedule', 'prompt', 'action:gdrive'], { waitingSince: NOW - 20 * MIN }),
  ],
  tower: [
    listed('g1', 'Index new documents', ['start:connector:gdrive', 'prompt'], { lastStatus: 'running' }),
    listed('g2', 'Model speed test', ['start:schedule', 'shell', 'action:linear'], { nextRunAt: NOW + 2 * DAY }),
    listed('g3', 'Make video previews', ['start:connector:gdrive', 'shell', 'action:gdrive', 'action:slack']),
  ],
};
/** A person with a few short automations on two computers, and no app in any of them. */
const alone = (id: string, name: string, cron: string, extra: object = {}) => wf(id, name, [{ kind: 'schedule', cron }], [S('do', name, 'prompt', 'Do it.')], extra);
const few = [
  alone('pr', 'Review every PR (studio-site)', '*/15 * * * *', { nextRunAt: NOW + 10 * MIN, lastRunAt: NOW - 11 * MIN }), alone('ux', 'UX reviewer', '0 */12 * * *', { nextRunAt: NOW + 11 * HOUR, lastRunAt: NOW - 47 * MIN }), alone('daily', 'Daily PR check', '56 20 * * *', { nextRunAt: NOW + 19 * HOUR }),
];
const fewRemote = [listed('f1', 'Studio monthly invoice', ['start:schedule', 'shell'], { lastStatus: 'failure', lastRunAt: NOW - 2 * DAY, nextRunAt: NOW + 7 * HOUR }), listed('f2', 'File scanned receipts', ['start:schedule', 'shell'], { waitingSince: NOW - 20 * MIN })];
const computers = [
  { id: 'laptop', name: 'Travel laptop', state: 'online', change: true, read: true, icon: 'laptop' }, { id: 'tower', name: 'GPU tower', state: 'online', change: true, read: true, icon: 'server' },
];
/** A made-up device id of the real shape. */
const device = (n: number) => (n + 1).toString(16).padStart(8, '0').repeat(4);
const runner = (label: string, state: string, busy = 0) => ({ label, state, busy, slots: 2 });
const shared = [
  { deviceId: device(0), name: 'Build mini 1', os: 'macos', online: true, you: false, ownerEmail: 'ren@example.com', runners: [runner('Release checks', 'running', 1), runner('Nightly build', 'ready')] },
  { deviceId: device(1), name: 'Build mini 2', os: 'macos', online: true, you: false, ownerEmail: 'ren@example.com', runners: [runner('Site checks', 'ready')] },
  { deviceId: device(2), name: 'Render box', os: 'linux', online: true, you: false, ownerEmail: 'ines@example.com', runners: [runner('Render tests', 'waiting')] },
  { deviceId: device(3), name: 'Front desk', os: 'windows', online: false, you: false, ownerEmail: 'theo@example.com', runners: [] },
];
const settings = { providers: [], defaultProviderId: 'cloud', defaultModelId: 'big', workspaceFolders: [], workspaces: [], monitors: {}, theme: 'dark', experimental: { fleet: true } };
const providers = [{ id: 'cloud', kind: 'anthropic', baseUrl: '', enabled: true, label: 'Example model', auth: 'none' }];

/** This Mac's own CI runner, as the daemon lists it. */
const ciJob = (repo: string, workflow: string, job: string, jobId: number) => ({ repo, runId: jobId, jobId, workflow, job });
const ownRunner = {
  config: { id: 'r1', scope: { kind: 'org', org: 'studio' }, label: 'nekko-cloud-mac', settings: { ...DEFAULT_RUNNER_SETTINGS, enabled: true, macosSlots: 2, linuxSlots: 1 } },
  state: 'running', reasons: [], available: 2, limit: null, awake: true, error: null, today: { jobs: 4, seconds: 3120 }, repos: ['studio/app', 'studio/site'], forkApprovalOpen: false, suggestedSize: null,
  host: { ramMb: 65536, cores: 16, recommendedMemoryMb: 16384, runnerMemoryMb: 24576, cpusPerVm: 6, onBattery: false, batteryPct: 100, networkId: 'studio', networkTrusted: true },
  slots: [{ state: 'running', since: NOW / 1000 - 300, drainEndsAt: null, job: { ...ciJob('studio/app', 'iOS', 'Build and test', 2), steps: { done: 4, total: 8, current: 'Run the tests' } } }],
  queue: [{ ...ciJob('studio/site', 'Checks', 'Screenshots', 3), createdAt: new Date(NOW - 2 * MIN).toISOString(), declined: false, accepted: false }],
  recent: [1, 2, 3].map((n) => ({ ts: NOW / 1000 - n * 3600, runnerId: 'r1', repo: n === 2 ? 'studio/site' : 'studio/app', workflow: n === 2 ? 'Checks' : 'iOS', job: n === 2 ? 'Screenshots' : 'Build and test', result: 'finished', seconds: n * 260, reason: [] })),
};
let ci = false;

const listeners: Record<string, Set<(v: any) => void>> = {};
const on = (name: string) => (cb: (v: any) => void) => { (listeners[name] ??= new Set()).add(cb); return () => listeners[name].delete(cb); };
const emit = (name: string, v: any) => { for (const f of [...(listeners[name] ?? [])]) f(v); };
const push = () => emit('workflows', { ...snapshot });
const calls: any[] = [];
let session: any = null;
let big = false, small = false;
const calm = { chatActive: false, userActive: false, strain: [] };
localStorage.setItem('fleet:default', JSON.stringify({ setupSeen: true, hosts: { here: { model: 'Small 8B', tier: 'Quick', dedicated: false }, laptop: { model: 'Small 8B', tier: 'Standard', dedicated: false }, tower: { model: 'Large 32B', tier: 'Heavy', dedicated: true } }, queue: [] }));
const teamOf = (n: number) => Array.from({ length: n }, (_, i) => ({ deviceId: device(i), name: `Desk ${i + 1}`, os: 'macos', online: i % 9 !== 4, you: false, ownerEmail: `${['maya', 'ren', 'ines', 'theo', 'aki', 'bea', 'cole', 'dina', 'emil', 'fay', 'gus', 'hana'][i % 12]}@example.com`, runners: [runner(`Checks ${i + 1}`, i % 7 === 0 ? 'running' : i === 16 ? 'error' : 'ready', i % 7 === 0 ? 1 : 0), ...(i % 3 ? [] : [runner(`Release ${i + 1}`, 'ready')])] }));
const bridge: any = {
  listWorkflows: async () => snapshot, onWorkflowsUpdated: on('workflows'), listTasks: async () => [
    { id: 'day', title: 'What I did today', kind: 'recurring', prompt: 'p', intervalMs: DAY, status: 'active', createdAt: NOW - 9 * DAY, runCount: 5, lastRunAt: NOW - 16 * HOUR, nextRunAt: NOW + 8 * HOUR, system: 'whatIDid.day' }], onTasksUpdated: on('tasks'),
  listRunners: async () => (ci ? [ownRunner] : []), onRunnersChanged: on('runners'), fleetActivity: async () => ({ ...calm, form: 'desktop' }), engineStatus: async () => ({ running: true, resident: [{ id: 'Small 8B' }] }), computerEngineStatus: async (id: string) => ({ running: true, resident: id === 'tower' ? [{ id: 'Large 32B' }, { id: 'Small 8B' }] : [{ id: 'Small 8B' }] }),
  computerRead: async (id: string, channel: string) => (channel === 'activity:state' ? { ...calm, form: id === 'tower' ? 'server' : 'laptop', chatActive: id === 'tower' } : channel === 'workflows:list' ? (small ? (id === 'laptop' ? fewRemote : []) : remote[id] ?? []) : channel === 'tasks:list' ? [] : null),
  orgList: async () => ({ orgs: [{ id: 'o', name: 'Studio', hasKey: true, role: 'owner' }], invites: [] }), fleetList: async () => ({ orgId: 'o', orgKeyId: 1, computers: big ? teamOf(47) : shared }), fleetRunners: async () => ({ orgs: [] }),
  listProviders: async () => providers, listModels: async () => [{ id: 'big', name: 'Example' }],
  updateWorkflow: async (id: string, patch: any) => { calls.push(['updateWorkflow', id, patch]); let out: any; snapshot = { ...snapshot, workflows: snapshot.workflows.map((w) => (w.id === id ? (out = { ...w, ...patch, updatedAt: NOW + calls.length }) : w)) }; push(); return out; },
  createSession: async () => (session = { id: 'chat-1', title: '', messages: [] }), setSessionOptions: async (_id: string, patch: any) => { calls.push(['setSessionOptions', patch]); return (session = { ...session, ...patch }); }, getSession: async () => session,
  sendChat: async (o: any) => {
    calls.push(['sendChat', o.text]);
    const say = (e: object, ms: number) => setTimeout(() => emit('agent', { sessionId: o.sessionId, ...e }), ms);
    const live = snapshot.workflows.find((w) => w.id === 'report');
    say({ type: 'tool_call', call: { id: 'c', name: 'propose_automation', input: {} } }, 200);
    say({ type: 'tool_result', result: { toolCallId: 'c', output: 'drafted', automation: { kind: 'change', at: NOW, workflowId: 'report', name: 'Monthly report', updatedAt: live.updatedAt, patch: {
      triggers: [{ id: 'new-t', kind: 'schedule', cron: '0 10 * * 1-5' }],
      steps: [{ keep: 'check' }, { keep: 'draft' }, { keep: 'ask' }, { add: S('done', 'Tell Slack it is sent', 'action', 'slack.postMessage', { params: { channel: '#studio', text: 'The report is sent.' } }) }],
    } } } }, 500);
    say({ type: 'text', delta: 'It starts on weekdays at 10:00, and tells Slack when it is sent.' }, 700);
    say({ type: 'done', messageId: 'm' }, 800);
  },
  listSessionSummaries: async () => [], getCustomizations: async () => ({}), onAgentEvent: on('agent'), acpApps: async () => [], getClaudeCapability: async () => ({ claude: false }),
  updateSettings: async (patch: any) => ({ ...useStore.getState().settings, ...patch }), getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'darwin' }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get: (t, k: string) => (k in t ? t[k] : k.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) }) });

function Fixture() {
  const [scene, setScene] = useState<{ page: 'fleet' | 'workflows'; n: number }>({ page: 'fleet', n: 0 });
  const show = (page: 'fleet' | 'workflows', opts: { big?: boolean; few?: boolean; ci?: boolean } = {}) => {
    big = !!opts.big;
    small = !!opts.few;
    ci = !!opts.ci;
    calls.length = 0;
    useFlowScope.getState().fit();
    snapshot = small ? { workflows: few, runs: [] } : { workflows: [prs, report, mail, bugs, checks], runs };
    useStore.setState({ view: page, providers: providers as any, activeProviderId: 'cloud', activeModelId: 'big', computers: computers as any, hasFleet: true, sessions: [] as any, settings: settings as any, workflowFocus: null, ciRunnersFocus: false });
    setScene((s) => ({ page, n: s.n + 1 }));
  };
  Object.assign(window, { flow: { show, calls, store: useStore } });
  return <div style={{ height: '100dvh' }} className="bg-paper" key={scene.n}>{scene.page === 'fleet' ? <FleetView /> : <WorkflowsView />}</div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
