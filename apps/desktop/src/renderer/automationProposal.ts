import {
  replacedByStart, triggerLabel,
  type AutomationProposal, type ChatMessage, type NewWorkflow, type ProviderConfig, type Workflow, type WorkflowStep, type WorkflowTrigger,
} from '@nekko-agent/shared';
import { msg, tx } from './texts.js';

/*
 * What an automation the agent drafted in a chat (#5804) says on its card, and
 * how the person's yes becomes a saved automation. The words are pure; the two
 * saves at the end run only from the card's buttons.
 */

const clock = (h: number, m: number) => new Date(2001, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const joined = (parts: string[]) => {
  try { return new Intl.ListFormat(undefined, { type: 'conjunction' }).format(parts); } catch { return parts.join(', '); }
};
/** 0 is Sunday, as in cron; 7 January 2001 was one. */
const dayName = (d: number) => new Date(2001, 0, 7 + d).toLocaleDateString([], { weekday: 'long' });

/** A cron with plain hours and one minute, in words; null for any other. */
function cronWords(cron: string): string | null {
  const [minute, hours, day, month, week, ...rest] = cron.trim().split(/\s+/);
  if (rest.length || month !== '*' || !/^\d+$/.test(minute ?? '') || !/^\d+(,\d+)*$/.test(hours ?? '')) return null;
  const time = joined(hours.split(',').map((h) => clock(Number(h), Number(minute))));
  if (day === '*' && week === '*') return tx('Every day at {time}', { time });
  if (day === '*' && week === '1-5') return tx('Monday to Friday at {time}', { time });
  if (day === '*' && /^[0-6](,[0-6])*$/.test(week)) return tx('{days} at {time}', { days: joined(week.split(',').map((d) => dayName(Number(d)))), time });
  if (week === '*' && /^\d+$/.test(day)) return tx('On day {day} of every month at {time}', { day, time });
  return null;
}

/** What starts it, in words. */
export function startWords(t: WorkflowTrigger): string {
  if (t.kind === 'schedule') {
    if (t.runAt) return tx('Once, {when}', { when: new Date(t.runAt).toLocaleString([], { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) });
    if (t.cron) return cronWords(t.cron) ?? triggerLabel(t);
    const minutes = Math.round((t.intervalMs ?? 0) / 60_000);
    if (minutes === 1) return tx('Every minute');
    if (minutes === 60) return tx('Every hour');
    if (minutes > 0) return minutes % 60 ? tx('Every {n} minutes', { n: minutes }) : tx('Every {n} hours', { n: minutes / 60 });
  }
  if (t.kind === 'connector' && t.connector === 'github' && t.repo) {
    if (t.event === 'pr_opened') return tx('When a pull request opens in {repo}', { repo: t.repo });
    if (t.event === 'pr_updated') return tx('When a pull request changes in {repo}', { repo: t.repo });
    if (t.event === 'workflow_run_failed') return tx('When checks fail in {repo}', { repo: t.repo });
  }
  return triggerLabel(t);
}

const ACCESS: Record<string, string> = {
  none: msg('Nothing but answer. It has no tools.'),
  read: msg('Read files in its folder. It changes nothing.'),
  allowlist: msg('Read files, web pages, git and GitHub. It changes nothing.'),
  workspace: msg('Read and change files, run commands and use your connected apps. Anything that would need your OK is refused.'),
};
const READS = ['Read', 'Grep', 'Glob', 'WebFetch', 'Bash(gh *)', 'Bash(git *)'];

/** What its runs may do, in words. */
export function accessWords(wf: Pick<NewWorkflow, 'toolAccess' | 'steps'>): string {
  const access = wf.toolAccess ?? 'workspace';
  const listed = (wf.steps ?? []).flatMap((s) => s.allowedTools ?? []);
  if (access === 'allowlist' && listed.some((t) => !READS.includes(t))) return tx('Only the tools its steps list: {tools}', { tools: [...new Set(listed)].join(', ') });
  return tx(ACCESS[access] ?? access);
}

/** When it tells the person about a run. */
export function notifyWords(notify: NewWorkflow['notify']): string {
  return notify === 'always' ? tx('After every run') : notify === 'off' ? tx('Never') : tx('Only when a run fails');
}

/** Where a failed step goes, when that is not simply stopping. */
export function failWords(step: WorkflowStep, steps: readonly WorkflowStep[]): string | null {
  const to = step.onFailure?.goto === 'step' ? steps.find((s) => s.id === (step.onFailure as { stepId?: string }).stepId)?.name : undefined;
  if (to) return tx('If it fails, back to {step}', { step: to });
  return step.continueOnError ? tx('If it fails, go on anyway') : null;
}

export type StepChange = { step: WorkflowStep; state: 'same' | 'new' | 'changed' | 'removed'; was?: string };

/** The steps a change leaves, then the ones it removes. */
export function stepChanges(before: readonly WorkflowStep[], after: readonly WorkflowStep[]): StepChange[] {
  const old = new Map(before.map((s) => [s.id, s]));
  const told = (s: WorkflowStep, all: readonly WorkflowStep[]) => JSON.stringify([s.name, s.run, failWords(s, all)]);
  return [
    ...after.map((step): StepChange => {
      const was = old.get(step.id);
      if (!was) return { step, state: 'new' };
      if (told(was, before) === told(step, after)) return { step, state: 'same' };
      return { step, state: 'changed', ...(was.run !== step.run ? { was: was.run } : {}) };
    }),
    ...before.filter((s) => !after.some((a) => a.id === s.id)).map((step): StepChange => ({ step, state: 'removed' })),
  ];
}

/** Whether a later proposal in the chat stands in for this one. */
export function replacedLater(messages: readonly Pick<ChatMessage, 'toolResult'>[], callId: string, proposal: AutomationProposal): boolean {
  const key = (p: AutomationProposal) => (p.kind === 'change' ? `id:${p.workflowId}` : `name:${p.draft.name.trim().toLowerCase()}`);
  const at = messages.findIndex((m) => m.toolResult?.toolCallId === callId);
  return at >= 0 && messages.slice(at + 1).some((m) => m.toolResult?.automation && key(m.toolResult.automation) === key(proposal));
}

/** A one-time run whose moment has gone. */
export const startPassed = (triggers: readonly WorkflowTrigger[] | undefined, now: number) =>
  !!triggers?.length && triggers.every((t) => t.kind === 'schedule' && !!t.runAt && t.runAt <= now);

/**
 * Why `provider` may not run with nobody there, or null when it may. The
 * daemon refuses such a run by the same rules; this says so before turning on.
 */
export async function unattendedRefusal(provider: ProviderConfig): Promise<string | null> {
  if (provider.kind === 'acp-agent') {
    if (provider.acpAgent?.allowUnattended) return null;
    const app = (await window.nekko.acpApps()).find((a) => a.id === provider.acpAgent?.appId);
    return app && !app.unattended ? tx('{name} does not run on its own: its plan is for a person using it.', { name: provider.label }) : null;
  }
  const status = await window.nekko.getClaudeCapability(provider.id, 'unattended_runs');
  return status.claude && status.state !== 'enabled' ? status.message ?? tx('Not available for this provider.') : null;
}

/** Turn on: save the draft, on, with the model the person sees on the card. */
export async function turnOnProposal(draft: NewWorkflow, model: { providerId: string; modelId: string }): Promise<Workflow> {
  // A second press after the first was saved but not noted on the chat makes no second one: the draft's start has its own id.
  const start = draft.triggers?.[0]?.id;
  const already = start ? (await window.nekko.listWorkflows()).workflows.find((w) => w.triggers.some((t) => t.id === start)) : undefined;
  if (already) return already;
  const made = await window.nekko.createWorkflow({ ...draft, ...model, enabled: true });
  if (!made) throw new Error(tx('It was not saved. Try again.'));
  return made;
}

/** Keep: save the change, unless the automation is gone or was changed after it was proposed. */
export async function keepProposal(p: Extract<AutomationProposal, { kind: 'change' }>): Promise<Workflow> {
  const live = (await window.nekko.listWorkflows()).workflows.find((w) => w.id === p.workflowId);
  if (!live) throw new Error(tx('This automation no longer exists.'));
  if (live.updatedAt !== p.updatedAt) throw new Error(tx('It was changed after this was proposed. Ask again to work from how it is now.'));
  const { triggers, ...rest } = p.patch;
  const patch = { ...rest, ...(triggers ? { triggers: [...live.triggers.filter((t) => !replacedByStart(t)), ...triggers] } : {}) };
  const saved = await window.nekko.updateWorkflow(live.id, patch as Partial<Workflow>);
  if (!saved) throw new Error(tx('It was not saved. Try again.'));
  return saved;
}

