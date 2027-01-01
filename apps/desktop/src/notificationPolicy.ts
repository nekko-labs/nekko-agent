import type { AgentEvent, Workflow, WorkflowRun } from '@nekko-agent/shared';
import { runOutcome, summarizeAsk } from '@nekko-agent/shared';
import { tx } from './shellTexts.js';

export interface NotificationContext {
  /** Whether notifications are enabled in Settings. */
  enabled: boolean;
  /** The window is hidden, minimized or behind another app. */
  windowHidden: boolean;
  /** The chat whose pane is on screen, if the chat view is showing. */
  visibleSessionId: string | null;
  /** The chat's title, for the body. */
  titleOf: (sessionId: string) => string | undefined;
}

export interface Notice {
  /** The chat a click opens; for a workflow run, `run:<id>` (it opens `link`). */
  sessionId: string;
  /** `safety-exit`: a phone signed out, stopped remote access or quit the app (SK-4). */
  kind: 'finished' | 'failed' | 'question' | 'approval' | 'run-failed' | 'run-waiting' | 'run-finished' | 'safety-exit' | 'limit-reset' | 'runner-alert' | 'billing-notice' | 'reminder' | 'fleet-setup' | 'phone-automations';
  title: string;
  body: string;
  /** Where a click goes, when not the chat (a workflow run). */
  link?: string;
}

/** Whether a notice shows at the person's level: When I'm needed leaves out what only says something finished. Pure. */
export function noticeWanted(kind: Notice['kind'], settings: { desktopNotifications?: boolean; notifyWhenNeeded?: boolean } | null | undefined): boolean {
  if (settings?.desktopNotifications === false) return false;
  return !(settings?.notifyWhenNeeded === true && (kind === 'finished' || kind === 'run-finished'));
}

/** Events that are not failures, just the user pressing Stop. */
const STOPS = new Set(['Stopped', 'Aborted', 'This operation was aborted']);

/** What, if anything, to tell the user about an event. Pure. */
export function decideNotification(event: AgentEvent, ctx: NotificationContext): Notice | null {
  const notice = noticeOf(event, ctx);
  // No list has a chat another program started: what it asks is on the Automations page.
  return notice && (event as { apiCreated?: boolean }).apiCreated === true ? { ...notice, link: AUTOMATIONS_LINK } : notice;
}

/** Opens the Automations page, where the chats other programs started ask their questions (#6333). */
export const AUTOMATIONS_LINK = 'nekko-agent://automations';

function noticeOf(event: AgentEvent, ctx: NotificationContext): Notice | null {
  if (!ctx.enabled) return null;
  if ((event as { relayOnly?: boolean }).relayOnly) return null;
  // A chat on screen in a focused window needs no toast; its pane shows it.
  if (!ctx.windowHidden && ctx.visibleSessionId === event.sessionId) return null;
  const chat = ctx.titleOf(event.sessionId)?.trim() || tx('A chat');
  switch (event.type) {
    case 'done':
      return { sessionId: event.sessionId, kind: 'finished', title: tx('Reply finished'), body: chat };
    case 'error':
      if (STOPS.has(event.message.trim())) return null;
      return { sessionId: event.sessionId, kind: 'failed', title: tx('Reply failed'), body: `${chat}: ${event.message.slice(0, 120)}` };
    case 'question':
      return { sessionId: event.sessionId, kind: 'question', title: tx('Nekko Agent has a question'), body: `${chat}: ${summarizeAsk(event.request).slice(0, 120)}` };
    case 'secret_request':
      // The name only: it is what the agent asked for, never a value.
      return { sessionId: event.sessionId, kind: 'question', title: tx('Nekko Agent needs a secret'), body: `${chat}: ${event.request.name}` };
    case 'tool_approval_required':
      return { sessionId: event.sessionId, kind: 'approval', title: tx('Approval needed'), body: `${chat}: ${event.reason || event.call.name}` };
    case 'limit_reset':
      return {
        sessionId: event.sessionId,
        kind: 'limit-reset',
        title: tx('Usage limit reset'),
        body: event.continuing ? tx('{chat}: continuing where it stopped.', { chat }) : tx('{chat}: open it and press Retry to carry on.', { chat }),
      };
    default:
      return null;
  }
}

/** Opens Next up on its To-dos tab, where a reminder's to-do is. */
export const TODOS_LINK = 'nekko-agent://next-up/todos';

/**
 * A to-do's reminder (`todos:reminder` from the daemon): the person asked to
 * be told, so it shows whatever is on screen; only the notifications switch
 * stops it. Pure.
 */
export function decideReminderNotice(reminder: { id?: unknown; title?: unknown; body?: unknown }, enabled: boolean): Notice | null {
  if (!enabled || typeof reminder?.id !== 'string' || typeof reminder.title !== 'string' || !reminder.title.trim()) return null;
  const body = typeof reminder.body === 'string' && reminder.body.trim() ? reminder.body : tx('Reminder from your to-dos');
  return { sessionId: `todo:${reminder.id}`, kind: 'reminder', title: reminder.title.slice(0, 120), body: body.slice(0, 120), link: TODOS_LINK };
}

/** Opens Fleet's guided setup, saying a phone asked for it. */
export const FLEET_SETUP_LINK = 'nekko-agent://fleet/setup';

/** A phone asked for Fleet setup while someone is at this computer. */
export function fleetSetupNotice(): Notice {
  return { sessionId: 'fleet:setup', kind: 'fleet-setup', title: tx('Set up Fleet on this computer?'), body: tx('Asked from your phone'), link: FLEET_SETUP_LINK };
}

/** A phone asked to change automations here (#5832). The app shows the question itself when it comes to the front. */
export function phoneAutomationsNotice(phone: { id: string; name?: string }): Notice {
  return {
    sessionId: `automations:${phone.id}`,
    kind: 'phone-automations',
    title: tx('Let {name} change automations?', { name: phone.name || tx('your phone') }),
    body: tx('It can’t until you say yes on this computer'),
    link: 'nekko-agent://settings',
  };
}

/** Opens a workflow run in the Workflows view. */
export function workflowRunLink(workflowId: string, runId: string): string {
  return `nekko-agent://workflow/run?workflow=${encodeURIComponent(workflowId)}&run=${encodeURIComponent(runId)}`;
}

/** Only workflow run links, never arbitrary commands. */
export function parseWorkflowRunLink(raw: string): { workflowId: string; runId: string } | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'nekko-agent:' || url.hostname !== 'workflow' || url.pathname !== '/run') return null;
    const workflowId = url.searchParams.get('workflow');
    const runId = url.searchParams.get('run');
    return workflowId && runId ? { workflowId, runId } : null;
  } catch { return null; }
}

export interface RunNoticeContext {
  enabled: boolean;
  /** The Workflows view is on screen in a focused window: its rows already say it. */
  workflowsVisible: boolean;
}

const firstLine = (text: string) => text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';

/**
 * What, if anything, to tell the user about a finished workflow run. Failures
 * notify unless the workflow says never; passes only when it asks for every
 * run (a digest). Pure.
 */
/** What a run is told by, once: its question while it waits, then how it ended. Null: nothing to tell yet. */
export function runNoticeKey(run: WorkflowRun, since: number): string | null {
  if (run.status === 'waiting') return (run.approval?.askedAt ?? 0) >= since ? `${run.id}:${run.approval?.hash}` : null;
  return (run.status === 'success' || run.status === 'failure') && (run.endedAt ?? 0) >= since ? run.id : null;
}

export function decideRunNotice(run: WorkflowRun, wf: Pick<Workflow, 'id' | 'name' | 'notify' | 'steps' | 'chat'>, ctx: RunNoticeContext): Notice | null {
  if (!ctx.enabled || ctx.workflowsVisible) return null;
  // A question is not a result: it is asked whatever the automation tells about its runs.
  if (run.status === 'waiting' && run.approval) {
    const step = wf.steps.find((s) => s.id === run.approval!.stepId)?.name;
    return { sessionId: `run:${run.id}`, kind: 'run-waiting', title: tx('{name} needs your yes', { name: wf.name }), body: (step ?? '').slice(0, 120), link: workflowRunLink(wf.id, run.id) };
  }
  // One made in a chat answers there, and the chat says how its reply went.
  const notify = wf.notify ?? (wf.chat ? 'off' : 'failure');
  const link = workflowRunLink(wf.id, run.id);
  const { failed, result } = runOutcome(run, wf.steps);
  // It will not run again by itself: told whatever it tells about its runs, and once.
  if (run.pausedIt) {
    return { sessionId: `run:${run.id}`, kind: 'run-failed', title: tx('{name} paused itself', { name: wf.name }), body: tx('It failed {n} times in a row.', { n: run.failStreak ?? 0 }), link };
  }
  if (notify === 'off') return null;
  // The first failure is told, and then that it paused. Not every one between.
  if ((run.failStreak ?? 0) > 1 && notify !== 'always') return null;
  if (run.status === 'failure') {
    // A reason it can name is said in plain words, and is not a failure.
    if (run.reason && run.message) {
      const title = run.reason.kind === 'setup' ? tx('{name} needs setup', { name: wf.name }) : run.reason.kind === 'signIn' ? tx('{name} needs you', { name: wf.name }) : tx('{name} stopped', { name: wf.name });
      return { sessionId: `run:${run.id}`, kind: 'run-failed', title, body: firstLine(run.message).slice(0, 120), link };
    }
    // What a command or a service wrote waits under Technical details.
    const body = failed ? tx('It stopped at "{step}".', { step: failed.name }) : tx('It stopped before it was done.');
    return { sessionId: `run:${run.id}`, kind: 'run-failed', title: tx('{name} stopped', { name: wf.name }), body: body.slice(0, 120), link };
  }
  if (run.status === 'success' && notify === 'always') {
    const body = firstLine(result?.text ?? '') || tx('The run passed.');
    return { sessionId: `run:${run.id}`, kind: 'run-finished', title: tx('{name} finished', { name: wf.name }), body: body.slice(0, 120), link };
  }
  return null;
}

