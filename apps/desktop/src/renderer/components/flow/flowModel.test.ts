import { automationShape, type AutomationProposal, type AutomationTask, type Workflow, type WorkflowRun } from '@nekko-agent/shared';
import { describe, expect, it } from 'vitest';
import { appsOf, hits, itemOfWorkflow, itemsOf, readScope, stopsOf, stopsOfShape, stopsWith, tapTag, YOU, type FlowItem, type Names } from './flowModel.js';

const NOW = Date.UTC(2026, 0, 5, 12);
const wf = (over: Partial<Workflow> = {}): Workflow => ({
  id: 'report', name: 'Monthly report', category: 'Work', enabled: true, createdAt: 1, updatedAt: 5, lastRunAt: NOW - 3_600_000, lastStatus: 'success',
  triggers: [{ id: 't', kind: 'schedule', cron: '7 9 * * *' }],
  steps: [
    { id: 'check', name: 'Check the brief', kind: 'prompt', run: 'SECRET words' }, { id: 'draft', name: 'Write the email', kind: 'action', run: 'gmail.createDraft' },
    { id: 'ask', name: 'Review it', kind: 'approve', run: '{{steps.check.output}}' }, { id: 'tell', name: 'Tell the team', kind: 'action', run: 'slack.postMessage' },
  ], ...over,
});
const at = { computer: 'here', person: YOU, remote: false }, away = { computer: 'tower', person: YOU, remote: true };
const run = (over: Partial<WorkflowRun>): WorkflowRun => ({ id: 'r', workflowId: 'report', status: 'success', triggerKind: 'schedule', startedAt: NOW - 60_000, steps: [], ...over });

describe('an automation as stops', () => {
  it('says what each stop is, and which app it uses', () => {
    const stops = stopsOf(wf());
    expect(stops.map((s) => [s.role, s.app])).toEqual([['start', undefined], ['agent', undefined], ['app', 'gmail'], ['ask', undefined], ['app', 'slack']]);
    expect(appsOf(stops)).toEqual(['gmail', 'slack']);
  });
  it('starts by hand when nothing else starts it, and leaves a start that is off out', () => {
    expect(stopsOf(wf({ triggers: [] }))[0].name).toBe('When you start it');
    expect(stopsOf(wf({ triggers: [{ id: 'g', kind: 'connector', connector: 'gmail', event: 'message', enabled: false }] })).filter((s) => s.role === 'start')).toHaveLength(1);
    expect(stopsOf(wf({ triggers: [{ id: 'g', kind: 'connector', connector: 'gmail', event: 'message' }] }))[0]).toMatchObject({ app: 'gmail', name: 'Something new in Gmail' });
  });
  it('shows where the last run stopped or asks', () => {
    const failed = run({ status: 'failure', steps: [{ stepId: 'check', status: 'success', attempt: 1, startedAt: 1 }, { stepId: 'draft', status: 'failure', attempt: 1, startedAt: 2, error: 'no' }] });
    expect(stopsOf(wf(), failed).find((s) => s.did)).toMatchObject({ stepId: 'draft', did: 'failed' });
    const asks = run({ status: 'waiting', steps: [{ stepId: 'ask', status: 'running', attempt: 1, startedAt: 1 }], approval: { stepId: 'ask', text: '', files: [], hash: 'h', askedAt: 1, expiresAt: 2 } });
    expect(stopsOf(wf(), asks).find((s) => s.did === 'asks')?.stepId).toBe('ask');
  });
});

describe('another computer\'s automation', () => {
  it('is drawn from its shape alone, with no word of its own in it', () => {
    const shape = automationShape(wf());
    expect(shape).toEqual(['start:schedule', 'prompt', 'action:gmail', 'approve', 'action:slack']);
    expect(JSON.stringify(shape)).not.toMatch(/SECRET|brief|report/);
    const item = itemOfWorkflow({ id: 'x', name: 'Listed', enabled: true, lastStatus: 'success', shape }, away, [], NOW);
    expect(item).toMatchObject({ remote: true, kind: 'scheduled', apps: ['gmail', 'slack'] });
    expect(item.workflow).toBeUndefined();
  });
  it('ignores what this build does not know, and lives without a shape', () => {
    expect(stopsOfShape(['start:telepathy', 'dance', 7, 'action:not-an-app', 'constructor'])).toMatchObject([{ role: 'app', app: undefined }]);
    expect(stopsOfShape(undefined)).toEqual([]);
    expect(itemOfWorkflow({ id: 'x', name: 'Old', enabled: true, nextRunAt: NOW + 1 }, away, [], NOW)).toMatchObject({ kind: 'scheduled', stops: [], apps: [] });
  });
  it('takes only plain ids and fixed words into a shape', () => {
    expect(automationShape({ triggers: [{ kind: 'connector', connector: 'https://x?key=1' }, { kind: 'odd' }, null], steps: [{ kind: 'action', run: 'SECRET VALUE.op' }, { kind: 'shell', run: 'rm x.y' }, 3] }))
      .toEqual(['start:connector', 'action', 'shell']);
  });
});

describe('what state it is in', () => {
  const state = (over: Partial<Workflow>, runs: WorkflowRun[] = []) => itemOfWorkflow(wf(over), at, runs, NOW).state;
  it('needs the person only when a person can do something', () => {
    expect(state({})).toBe('ready');
    expect(state({ lastStatus: 'failure' }, [run({ status: 'failure' })])).toBe('needs');
    expect(state({ lastStatus: 'failure' }, [run({ status: 'failure', reason: { kind: 'network' } })])).toBe('ready');
    expect(state({ needs: [{ kind: 'connector', id: 'gmail', label: 'Gmail', stepIds: ['draft'] }] })).toBe('needs');
    expect(state({}, [run({ status: 'waiting' })])).toBe('needs');
    expect(state({ enabled: false, autoPaused: { at: 1, failures: 3, since: 1, runId: 'r' } })).toBe('needs');
    expect(state({ enabled: false })).toBe('off');
    expect(state({ waitingSince: 1 })).toBe('waiting');
    expect(state({}, [run({ status: 'running' })])).toBe('running');
  });
});

it('lists one automation once, though a computer names it among its tasks too', () => {
  const task = (id: string, over: object = {}) => ({ id, title: id, status: 'active', kind: 'recurring', prompt: '', createdAt: 1, runCount: 0, ...over }) as AutomationTask;
  const items = itemsOf(at, [wf()], [], [task('report'), task('day', { system: 'whatIDid.day' })], NOW);
  expect(items.map((i) => [i.id, i.kind])).toEqual([['report', 'scheduled'], ['day', 'builtin']]);
});

describe('a draft on the line', () => {
  const change = (patch: object) => ({ kind: 'change', at: 1, workflowId: 'report', name: 'Monthly report', updatedAt: 5, patch }) as AutomationProposal;
  it('marks what is new, changed and taken out, with the old words', () => {
    const stops = stopsWith(change({
      triggers: [{ id: 'n', kind: 'schedule', cron: '0 10 * * 1-5' }],
      steps: [{ keep: 'check', set: { name: 'Read the brief' } }, { keep: 'draft' }, { add: { id: 'new', name: 'File it', kind: 'action', run: 'linear.createIssue' } }, { keep: 'ask' }],
    }), wf());
    expect(stops.map((s) => s.change)).toEqual(['changed', 'changed', undefined, 'new', undefined, 'removed']);
    expect(stops[0].was).toBeTruthy();
    expect(stops[1].was).toBe('Check the brief');
    expect(appsOf(stops)).toEqual(['gmail', 'linear']);
  });
  it('leaves the steps alone when only the time changes', () => {
    expect(stopsWith(change({ triggers: [{ id: 'n', kind: 'schedule', cron: '0 10 * * *' }] }), wf()).filter((s) => s.change)).toHaveLength(1);
  });
});

const item = (key: string, over: Partial<FlowItem>): FlowItem => ({ key, id: key, kind: 'scheduled', title: key, computer: 'here', person: YOU, state: 'ready', note: '', stops: [], apps: [], ...over });
const items = [item('Mail', { apps: ['gmail'] }), item('Weekly brief', { apps: ['gmail', 'gcal'], person: 'ren', computer: 'mini' }), item('Checks', { apps: ['github'], person: 'ren', computer: 'mini', state: 'running', kind: 'ci' })];
const names: Names = {
  items, people: [{ id: YOU, name: 'You' }, { id: 'ren', name: 'Ren' }],
  computers: [{ id: 'here', name: 'This computer', person: YOU, kind: 'pc', art: 'free' }, { id: 'mini', name: 'Build mini 1', person: 'ren', kind: 'pc', art: 'free' }],
};

describe('tapping', () => {
  it('narrows while something matches, and starts again when nothing would', () => {
    const app = tapTag({}, 'app', 'gmail', items);
    expect(tapTag(app, 'person', 'ren', items)).toEqual({ app: 'gmail', person: 'ren' });
    expect(tapTag({ app: 'gmail', person: 'ren' }, 'state', 'running', items)).toEqual({ state: 'running' });
    expect(tapTag(app, 'app', 'gmail', items)).toEqual({});
  });
  it('holds a person or one of their computers, never both', () => {
    expect(tapTag({ person: 'ren' }, 'computer', 'mini', items)).toEqual({ computer: 'mini' });
    expect(tapTag({ computer: 'mini' }, 'person', 'ren', items)).toEqual({ person: 'ren' });
  });
  it('finds one app across people', () => expect(items.filter((i) => hits(i, { app: 'gmail' })).map((i) => i.person)).toEqual([YOU, 'ren']));
});

describe('words that move the map', () => {
  it.each([
    ['What uses Gmail?', { app: 'gmail' }], ['show me Ren', { person: 'ren' }], ['Ren and Gmail', { app: 'gmail', person: 'ren' }],
    ['Build mini 1', { computer: 'mini' }], ['what is running', { state: 'running' }], ['what needs me?', { state: 'needs' }], ['show everything', {}],
  ])('%s', (text, tags) => expect(readScope(text, names)).toEqual({ do: 'tags', tags }));
  it('opens one by its name', () => expect(readScope('open weekly brief', names)).toEqual({ do: 'open', key: 'Weekly brief' }));
  it.each(['Email Ren when Gmail is slow', 'Make an automation that posts to Slack', 'Weekdays at 10:00', 'delete Checks', 'stop everything', 'run', '', '???'])('leaves "%s" for the agent', (text) => expect(readScope(text, names)).toBeNull());
});
