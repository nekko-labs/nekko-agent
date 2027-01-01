import { describe, expect, it } from 'vitest';
import type { Workflow, WorkflowRun } from '@nekko-agent/shared';
import { AUTOMATIONS_LINK, decideNotification, decideReminderNotice, decideRunNotice, noticeWanted, runNoticeKey, parseWorkflowRunLink, TODOS_LINK, workflowRunLink } from './notificationPolicy.js';

const wf: Pick<Workflow, 'id' | 'name' | 'notify' | 'steps'> = {
  id: 'w1',
  name: 'Nightly dependency check',
  steps: [
    { id: 'a', name: 'Check for outdated packages', kind: 'shell', run: 'npm outdated' },
    { id: 'b', name: 'Write it up', kind: 'prompt', run: 'Summarize' },
  ],
};
const run = (over: Partial<WorkflowRun>): WorkflowRun => ({ id: 'r1', workflowId: 'w1', status: 'success', triggerKind: 'schedule', startedAt: 1, endedAt: 2, steps: [], ...over });
const ctx = { enabled: true, workflowsVisible: false };
const failed = run({ status: 'failure', steps: [{ stepId: 'a', status: 'failure', attempt: 1, startedAt: 1, error: 'Command failed: npm outdated\nnpm ERR! missing package.json' }] });
const passed = run({ steps: [{ stepId: 'b', status: 'success', attempt: 1, startedAt: 1, output: '\nTwo updates matter: react and vite. ⟦PASS⟧' }] });

describe('workflow run notices', () => {
  it('tells a failure by default, naming the step, and links to the run', () => {
    expect(decideRunNotice(failed, wf, ctx)).toEqual({
      sessionId: 'run:r1',
      kind: 'run-failed',
      title: 'Nightly dependency check stopped',
      body: 'It stopped at "Check for outdated packages".',
      link: 'nekko-agent://workflow/run?workflow=w1&run=r1',
    });
    expect(decideRunNotice(run({ status: 'failure', message: 'Run failed: fatal: no ref' }), wf, ctx)?.body).toBe('It stopped before it was done.');
  });

  it('tells the first of several failures, then once that it paused, whatever it tells about its runs', () => {
    const nth = (failStreak: number, more = {}) => ({ ...failed, failStreak, ...more });
    expect(decideRunNotice(nth(1), wf, ctx)).toMatchObject({ title: 'Nightly dependency check stopped' });
    expect(decideRunNotice(nth(2), wf, ctx)).toBeNull();
    expect(decideRunNotice(nth(2), { ...wf, notify: 'always' }, ctx)).not.toBeNull();
    for (const notify of ['off', 'failure', 'always'] as const) {
      expect(decideRunNotice(nth(3, { pausedIt: true }), { ...wf, notify }, ctx)).toMatchObject({ title: 'Nightly dependency check paused itself', body: 'It failed 3 times in a row.' });
    }
  });

  it('says a known reason in plain words, without the raw text', () => {
    const reason = { kind: 'signIn' as const, need: { kind: 'hypergate' as const, id: 'gmail', label: 'Gmail', stepIds: ['a'] } };
    const notice = decideRunNotice({ ...failed, reason, message: '"Check" is signed out of Gmail. Sign in again to carry on.' }, wf, ctx);
    expect(notice).toMatchObject({ title: 'Nightly dependency check needs you', body: '"Check" is signed out of Gmail. Sign in again to carry on.' });
  });

  it('asks what a waiting run asks even when told to stay quiet, and once per question', () => {
    const approval = { stepId: 'b', text: 'Hi', files: [], hash: 'h1', askedAt: 5, expiresAt: 9 };
    const asks = run({ status: 'waiting', endedAt: undefined, approval });
    expect(decideRunNotice(asks, { ...wf, notify: 'off' }, ctx)).toMatchObject({ kind: 'run-waiting', title: 'Nightly dependency check needs your yes', body: 'Write it up' });
    expect(runNoticeKey(asks, 5)).toBe('r1:h1');
    expect(runNoticeKey(asks, 6)).toBeNull();
    expect(runNoticeKey({ ...asks, status: 'running' }, 0)).toBeNull();
  });

  it('leaves a failure to the chat it was made in, unless asked to tell', () => {
    expect(decideRunNotice(failed, { ...wf, chat: { sessionId: 's' } }, ctx)).toBeNull();
    expect(decideRunNotice(failed, { ...wf, chat: { sessionId: 's' }, notify: 'failure' }, ctx)?.kind).toBe('run-failed');
  });

  it('tells a pass only when the workflow asks for every run', () => {
    expect(decideRunNotice(passed, wf, ctx)).toBeNull();
    expect(decideRunNotice(passed, { ...wf, notify: 'always' }, ctx)).toMatchObject({ kind: 'run-finished', title: 'Nightly dependency check finished', body: 'Two updates matter: react and vite.' });
  });

  it('stays quiet when off, opted out, cancelled, or the Workflows view is on screen', () => {
    expect(decideRunNotice(failed, { ...wf, notify: 'off' }, ctx)).toBeNull();
    expect(decideRunNotice(failed, wf, { ...ctx, enabled: false })).toBeNull();
    expect(decideRunNotice(failed, wf, { ...ctx, workflowsVisible: true })).toBeNull();
    expect(decideRunNotice(run({ status: 'cancelled' }), { ...wf, notify: 'always' }, ctx)).toBeNull();
  });

  it('round-trips run links and refuses anything else', () => {
    expect(parseWorkflowRunLink(workflowRunLink('a b', 'r/1'))).toEqual({ workflowId: 'a b', runId: 'r/1' });
    for (const raw of ['nekko-agent://workflow/run?workflow=w', 'nekko-agent://session/open?id=a', 'https://workflow/run?workflow=w&run=r', 'nope']) {
      expect(parseWorkflowRunLink(raw)).toBeNull();
    }
  });
});

describe('a chat another program started (#6333)', () => {
  const ctx = { enabled: true, windowHidden: true, visibleSessionId: null, titleOf: () => 'Bot' };
  const asked = { type: 'tool_approval_required', sessionId: 's', call: { id: 'c', name: 'bash', input: {} }, reason: 'Pushes', severity: 'low' } as const;
  it('opens the Automations page, and any other chat opens itself', () => {
    expect(decideNotification({ ...asked, apiCreated: true } as never, ctx)?.link).toBe(AUTOMATIONS_LINK);
    expect(decideNotification(asked, ctx)?.link).toBeUndefined();
  });
});

describe('usage limit reset reminder', () => {
  const chatCtx = { enabled: true, windowHidden: true, visibleSessionId: null, titleOf: () => 'Fix the build' };

  it('says the limit reset and the chat is carrying on', () => {
    expect(decideNotification({ type: 'limit_reset', sessionId: 's1', continuing: true }, chatCtx)).toEqual({
      sessionId: 's1', kind: 'limit-reset', title: 'Usage limit reset', body: 'Fix the build: continuing where it stopped.',
    });
  });

  it('stays quiet for the chat already on screen', () => {
    expect(decideNotification({ type: 'limit_reset', sessionId: 's1', continuing: true }, { ...chatCtx, windowHidden: false, visibleSessionId: 's1' })).toBeNull();
  });
});

describe('to-do reminders', () => {
  it('shows the to-do as its title and opens To-dos, unless notifications are off or it is malformed', () => {
    expect(decideReminderNotice({ id: 'a', title: 'Water the plants', body: 'Every day' }, true))
      .toEqual({ sessionId: 'todo:a', kind: 'reminder', title: 'Water the plants', body: 'Every day', link: TODOS_LINK });
    expect(decideReminderNotice({ id: 'a', title: 'x', body: '' }, true)?.body).toBe('Reminder from your to-dos');
    expect(decideReminderNotice({ id: 'a', title: 'x'.repeat(300) }, true)?.title).toHaveLength(120);
    expect(decideReminderNotice({ id: 'a', title: 'Water' }, false)).toBeNull();
    expect(decideReminderNotice({ id: 'a', title: '  ' }, true)).toBeNull();
    expect(decideReminderNotice({ title: 'no id' }, true)).toBeNull();
  });
});

describe('the notification level', () => {
  it('lets everything through by default, only what needs the person at When I’m needed, and nothing when off', () => {
    const kinds = ['finished', 'run-finished', 'failed', 'question', 'approval', 'run-failed', 'run-waiting', 'reminder', 'billing-notice'] as const;
    expect(kinds.filter((k) => noticeWanted(k, {}))).toEqual(kinds);
    expect(kinds.filter((k) => noticeWanted(k, null))).toEqual(kinds);
    expect(kinds.filter((k) => noticeWanted(k, { notifyWhenNeeded: true }))).toEqual(kinds.slice(2));
    expect(kinds.filter((k) => noticeWanted(k, { desktopNotifications: false, notifyWhenNeeded: true }))).toEqual([]);
  });
});
