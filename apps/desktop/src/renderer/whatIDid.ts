/**
 * What I did: summaries of a period's work, written by system automations on
 * this computer (`spec/agents/next-up-panel.md`). Each period is one recurring
 * task with `system: 'whatIDid.<period>'` and `digestMs`, so the engine
 * appends the period's chats to its prompt and writes each summary in a
 * fresh chat (`crates/nekko-automation/src/digest.rs`).
 */
import type { AutomationTask, NewTask, Session } from '@nekko-agent/shared';

export type WhatIDidPeriod = 'day' | 'week' | 'month' | 'year';

const DAY = 86_400_000;

export const WHAT_I_DID_PERIODS: ReadonlyArray<{ id: WhatIDidPeriod; label: string; title: string; span: string; every: string; ms: number }> = [
  { id: 'day', label: 'Today', title: 'What I did today', span: 'the last 24 hours', every: 'every day', ms: DAY },
  { id: 'week', label: 'Week', title: 'What I did this week', span: 'the last 7 days', every: 'every week', ms: 7 * DAY },
  { id: 'month', label: 'Month', title: 'What I did this month', span: 'the last 30 days', every: 'every 30 days', ms: 30 * DAY },
  { id: 'year', label: 'Year', title: 'What I did this year', span: 'the last 365 days', every: 'every year', ms: 365 * DAY },
];

const SYSTEM_PREFIX = 'whatIDid.';

export const whatIDidSystem = (p: WhatIDidPeriod) => `${SYSTEM_PREFIX}${p}`;

export function periodOf(task: Pick<AutomationTask, 'system'>): WhatIDidPeriod | undefined {
  const id = task.system?.startsWith(SYSTEM_PREFIX) ? task.system.slice(SYSTEM_PREFIX.length) : undefined;
  return WHAT_I_DID_PERIODS.find((p) => p.id === id)?.id;
}

/** The prompt a period's automation runs; the engine appends the period's activity after it. */
export function whatIDidPrompt(p: WhatIDidPeriod): string {
  const period = WHAT_I_DID_PERIODS.find((x) => x.id === p)!;
  return [
    `Write a short summary of what I did in ${period.span}, from the activity listed below.`,
    'Start with one or two sentences on what mattered most.',
    'Then up to three short sections, as Markdown headings: "You" (what I worked on, decided or shipped), "Agents for you" (what automations, workflows and sub-agents did on my behalf) and "Carried over" (threads left open).',
    'Use bullets, keep each to one line, and link the pull requests listed. Use only the activity below and leave out a section with nothing in it. No preamble, and do not use tools.',
    'If there was no activity, say so in one line.',
  ].join(' ');
}

export function whatIDidTask(p: WhatIDidPeriod): NewTask {
  const period = WHAT_I_DID_PERIODS.find((x) => x.id === p)!;
  return { title: period.title, kind: 'recurring', prompt: whatIDidPrompt(p), intervalMs: period.ms, digestMs: period.ms, system: whatIDidSystem(p) };
}

/** The period's automation, if it is set up (the newest, should there be two). */
export function findWhatIDid(tasks: AutomationTask[], p: WhatIDidPeriod): AutomationTask | undefined {
  return tasks.filter((t) => t.system === whatIDidSystem(p)).sort((a, b) => b.createdAt - a.createdAt)[0];
}

/** The newest summary in a chat: its last assistant reply with text. */
export function latestSummary(session: Pick<Session, 'messages'> | null | undefined): { text: string; at: number } | undefined {
  const messages = session?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.content.trim()) return { text: m.content.trim(), at: m.createdAt };
  }
}

/** What a system automation does, in a line, for the System automations list. */
export function systemPurpose(task: Pick<AutomationTask, 'system'>): string {
  const p = periodOf(task);
  if (p) {
    const period = WHAT_I_DID_PERIODS.find((x) => x.id === p)!;
    return `Writes What I did for ${period.span} from your chats, ${period.every}. Shown in Next up.`;
  }
  return 'Set up by Nekko Agent.';
}

/** A file name for a saved summary: `what-i-did-today-2026-12-19.md`. */
export function summaryFileName(p: WhatIDidPeriod, at: number): string {
  const d = new Date(at);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const title = WHAT_I_DID_PERIODS.find((x) => x.id === p)!.title.toLowerCase().replace(/\s+/g, '-');
  return `${title}-${day}.md`;
}
