import {
  editedStep, replacedByStart, triggerLabel,
  type AutomationChange, type AutomationProposal, type ChatMessage, type NewWorkflow, type ProviderConfig, type Workflow, type WorkflowStep, type WorkflowTrigger,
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
  // Monday first, so a week reads Monday to Sunday and Saturday with Sunday sit together.
  const days = /^[0-7](,[0-7])*$/.test(week) ? [...new Set(week.split(',').map((d) => Number(d) || 7))].sort() : [];
  if (day === '*' && days.length === 7) return tx('Every day at {time}', { time });
  if (day === '*' && days.length > 2 && days.at(-1)! - days[0] === days.length - 1) return tx('{first} to {last} at {time}', { first: dayName(days[0]), last: dayName(days.at(-1)!), time });
  if (day === '*' && days.length) return tx('{days} at {time}', { days: joined(days.map(dayName)), time });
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
const WITH_ASK = msg('Read and change files, run commands and use your connected apps. It waits for your yes only where a step asks; anything else that would need your OK is refused.');
const READS = ['Read', 'Grep', 'Glob', 'WebFetch', 'Bash(gh *)', 'Bash(git *)'];

/** What its runs may do, in words. */
export function accessWords(wf: Pick<NewWorkflow, 'toolAccess' | 'steps'>): string {
  const access = wf.toolAccess ?? 'workspace';
  const listed = (wf.steps ?? []).flatMap((s) => s.allowedTools ?? []);
  const custom = access === 'allowlist' && listed.length > 0 && (listed.some((t) => !READS.includes(t)) || READS.some((t) => !listed.includes(t)));
  const words = custom ? tx('Only the tools its steps list: {tools}', { tools: [...new Set(listed)].join(', ') }) : tx(access === 'workspace' && wf.steps?.some((s) => s.kind === 'approve') ? WITH_ASK : ACCESS[access] ?? access);
  // The access holds the agent's steps; a command or an action does what it says.
  const fixed = access !== 'workspace' && wf.steps?.some((s) => s.kind === 'shell' || s.kind === 'action');
  return fixed ? `${words} ${tx('Its commands and actions run as they are written.')}` : words;
}

/** When it tells the person about a run. */
export function notifyWords(notify: NewWorkflow['notify']): string {
  return notify === 'always' ? tx('After every run') : notify === 'off' ? tx('Never') : tx('Only when a run fails');
}

/** Where a failed step goes, when that is not simply stopping. */
export function failWords(step: WorkflowStep, steps: readonly WorkflowStep[]): string | null {
  if (step.kind === 'approve') {
    const back = step.onFailure?.goto === 'step' ? step.onFailure.stepId : undefined;
    const name = back && steps.find((s) => s.id === back)?.name;
    return name ? tx('If you say no, back to {step}', { step: name }) : tx('If you say no, it stops there');
  }
  if (step.continueOnError || step.onFailure?.goto === 'next') return tx('If it fails, go on anyway');
  if (step.onFailure?.goto === 'end') return tx('If it fails, the run ends there without an error');
  const to = step.onFailure?.goto === 'step' ? steps.find((s) => s.id === (step.onFailure as { stepId?: string }).stepId)?.name : undefined;
  return to ? tx('If it fails, back to {step}', { step: to }) : null;
}

/** What is not an instruction to the agent, by name: a command runs as it is written. */
const KIND: Record<string, string> = {
  approve: msg('Waits for your yes'), shell: msg('Command'), action: msg('Action'), skill: msg('Skill'), workflow: msg('Automation') };
export const kindWords = (step: WorkflowStep) => (KIND[step.kind] ? tx(KIND[step.kind]) : null);

/** A step's text as the card says it: where a step that asks shows an earlier result, by that step's name. */
export const runWords = (step: Pick<WorkflowStep, 'kind'>, run: string, steps: readonly WorkflowStep[]) => (step.kind !== 'approve' ? run
  : run.replace(/\{\{steps\.([^{}]+)\.output\}\}/g, (all, id: string) => {
    const name = steps.find((s) => s.id === id)?.name;
    return name ? tx('[Shows what "{step}" made]', { step: name }) : all;
  }));

/** One line of a step's card: what it becomes, and what it was where that is known. */
export interface StepNote { was?: string; now: string }
export interface StepChange { step: WorkflowStep; state: 'same' | 'new' | 'changed' | 'removed'; was?: string; notes: StepNote[] }

const afterWords = (step: WorkflowStep, steps: readonly WorkflowStep[]) => {
  const to = step.onSuccess;
  if (!to || to.goto === 'next') return tx('After it: the next step');
  return to.goto === 'step' ? tx('After it: {step}', { step: steps.find((s) => s.id === to.stepId)?.name ?? to.stepId }) : tx('After it: the run ends');
};

/** A field of a step in words. One without words of its own is still shown, by its name in the file. */
function fieldWords(key: string, step: WorkflowStep, steps: readonly WorkflowStep[]): string {
  if (key === 'fails') return failWords(step, steps) ?? tx('If it fails, stop');
  if (key === 'onSuccess') return afterWords(step, steps);
  if (key === 'retries') return tx('Tries again after a failure: {n}', { n: step.retries ?? 0 });
  if (key === 'allowedTools') return step.allowedTools?.length ? tx('May use: {tools}', { tools: step.allowedTools.join(', ') }) : tx('May use no tools of its own');
  const value = (step as unknown as Record<string, unknown>)[key];
  return `${key}: ${typeof value === 'string' ? value : JSON.stringify(value) ?? tx('not set')}`;
}

/** Fields shown elsewhere on the card, or together. */
const FAILS = ['onFailure', 'continueOnError'];

/** The steps a new automation has. */
export const draftSteps = (steps: readonly WorkflowStep[]): StepChange[] => steps.map((step) => ({ step, state: 'same', notes: [] }));

/**
 * The steps a change leaves, then the ones it removes. Every field Keep would
 * change is in a row: `listsTools` says the step's own tools count, and are not
 * already told by the automation's access. `saved` is null once the automation
 * is no longer as it was when this was proposed: then only what the change says.
 */
export function stepChanges(patch: AutomationChange, saved: readonly WorkflowStep[] | null, now: readonly WorkflowStep[], listsTools: boolean): StepChange[] {
  const edits = patch.steps ?? [];
  const base = saved ?? now;
  const after = edits.map((e) => editedStep(base, e) ?? { id: 'keep' in e ? e.keep : '', name: '', kind: 'prompt' as const, run: '', ...('set' in e ? e.set : {}) });
  const rows = edits.flatMap((edit, i): StepChange[] => {
    const step = after[i];
    if ('add' in edit) return [{ step, state: 'new', notes: [] }];
    const keys = [...Object.keys(edit.set ?? {}), ...(edit.unset ?? [])];
    if (!keys.length) return step.name ? [{ step, state: 'same', notes: [] }] : [];
    const old = saved?.find((s) => s.id === edit.keep);
    const told = [...new Set(keys.map((k) => (FAILS.includes(k) ? 'fails' : k)))].filter((k) => k !== 'run' && (k !== 'allowedTools' || listsTools));
    const notes = told.map((k): StepNote => ({ now: fieldWords(k, step, after), ...(old ? { was: fieldWords(k, old, base) } : {}) }));
    // Tools only, and the access above says it: the step does what it did.
    if (!notes.length && !keys.includes('run')) return [{ step, state: 'same', notes }];
    return [{ step, state: 'changed', notes, ...(old && keys.includes('run') ? { was: old.run } : {}) }];
  });
  const kept = new Set(edits.map((e) => ('keep' in e ? e.keep : '')));
  return [...rows, ...(saved ?? []).filter((s) => !kept.has(s.id)).map((step): StepChange => ({
    step, state: 'removed', notes: step.kind === 'approve' ? [{ now: tx('It will no longer wait for your yes here.') }] : [],
  }))];
}

/** The names of the kept steps in their old order, when a change puts them in another. */
export function orderBefore(patch: AutomationChange, saved: readonly WorkflowStep[]): string[] | null {
  const kept = (patch.steps ?? []).flatMap((e) => ('keep' in e ? [e.keep] : []));
  const old = saved.filter((s) => kept.includes(s.id));
  return old.map((s) => s.id).join('\n') === kept.join('\n') ? null : old.map((s) => s.name);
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

/** Whether the saved automation is still the one the change was drafted from. */
export const sameAsProposed = (p: { updatedAt: number | null }, live: Workflow) => (live.updatedAt ?? null) === (p.updatedAt ?? null);

/** Keep: lay the change over the automation as it is saved, unless the automation is gone or was changed after it was proposed. */
export async function keepProposal(p: Extract<AutomationProposal, { kind: 'change' }>): Promise<Workflow> {
  const live = (await window.nekko.listWorkflows()).workflows.find((w) => w.id === p.workflowId);
  if (!live) throw new Error(tx('This automation no longer exists.'));
  if (!sameAsProposed(p, live)) throw new Error(tx('It was changed after this was proposed. Ask again to work from how it is now.'));
  const { triggers, steps, ...rest } = p.patch;
  const after = steps?.map((e) => editedStep(live.steps, e));
  if (after?.some((s) => !s)) throw new Error(tx('It was changed after this was proposed. Ask again to work from how it is now.'));
  const patch = {
    ...rest,
    ...(triggers ? { triggers: [...live.triggers.filter((t) => !replacedByStart(t)), ...triggers] } : {}),
    ...(after ? { steps: after } : {}),
  };
  const saved = await window.nekko.updateWorkflow(live.id, patch as Partial<Workflow>);
  if (!saved) throw new Error(tx('It was not saved. Try again.'));
  return saved;
}

