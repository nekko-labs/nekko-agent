/**
 * Feature usage for the opt-in usage reports (`feature_used`,
 * spec/platform/opt-in-usage-and-crash-reports.md). Every value is a fixed
 * word from this file, so a report never carries a title, a name or text.
 * Nothing is sent while reports are off (`capture` checks, and the engine
 * again).
 */
import type { PromptSource } from './promptSource.js';
import { useStore } from './store.js';
import { capture } from './telemetry.js';

/** The features that report their use, and that "Like this feature?" rates. */
export type Feature =
  | 'next_up'
  | 'next_up_brief'
  | 'next_up_list'
  | 'what_i_did'
  | 'todos'
  | 'notes'
  | 'model_brief'
  | 'system_automations'
  | 'connector_request';

/** What was done. */
export type FeatureAction =
  | 'opened' | 'closed' | 'viewed' | 'moved'
  | 'added' | 'done' | 'undone' | 'edited' | 'deleted' | 'reordered' | 'nested' | 'due_set' | 'reminder_set' | 'repeat_set'
  | 'set_up' | 'refreshed' | 'copied' | 'saved' | 'opened_chat' | 'removed' | 'paused' | 'resumed' | 'ran'
  | 'answered' | 'approved' | 'denied' | 'handed_off' | 'opened_ticket' | 'jumped'
  | 'turned_on' | 'turned_off' | 'source_on' | 'source_off' | 'updates_on' | 'updates_off' | 'marked_done' | 'commented' | 'opened_app_item'
  | 'sent' | 'agent_started' | 'prompt_copied';

/** Record a use of `feature`. `detail` is a fixed word too: a tab, a period, a side. */
export function track(feature: Feature, action: FeatureAction, detail?: string): void {
  capture('feature_used', detail ? { feature, action, detail } : { feature, action });
}

/** Snapshot consent at submission and check it again on acceptance. No replay
 * across an off/on cycle, or when both turn-start and send completion arrive. */
export function promptReport(feature: 'prompt_first' | 'prompt_reply' | 'prompt_question', source?: PromptSource) {
  const consent = useStore.getState().settings?.telemetry;
  if (!source || !consent?.enabled) return undefined;
  const { action, detail } = source;
  let reported = false;
  return () => {
    if (reported) return;
    reported = true;
    if (useStore.getState().settings?.telemetry?.installId === consent.installId) {
      capture('feature_used', { feature, action, detail });
    }
  };
}

/** Where a "Like this feature?" sits, as reports and Nekko Cloud's `feedback.source` name it. */
export type FeedbackSource = 'next_up' | 'automations';

/** Record a "Like this feature?" answer: never the note, only whether there was one. */
export function trackRating(feature: Feature, source: FeedbackSource, rating: 'up' | 'down', reasons: string[], wrote: boolean): void {
  capture('feature_rated', { feature, source, rating, reasons: reasons.join(','), wrote: wrote ? 'yes' : 'no' });
}
