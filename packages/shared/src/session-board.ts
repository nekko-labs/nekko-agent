/**
 * Which column a chat belongs in on the Agent board board.
 *
 * The board replaced two lists that answered the same question badly: "Now"
 * showed what was running, "Sessions" showed everything else in one flat pile,
 * and neither said the thing you actually open the app to find out — which of
 * these is waiting on *me*. A run that stopped to ask a question looked exactly
 * like a run that finished.
 *
 * So the lanes are derived from state, never assigned: there is nothing to drag
 * because a card's column is a fact about the chat, not a label someone put on
 * it. Move the work and the card moves itself.
 */

import type { ChatMessage, PendingInput } from './chat.js';

export type SessionLane = 'needs-you' | 'working' | 'idle';

export const LANE_META: Record<SessionLane, { title: string; blurb: string; tone: string }> = {
  'needs-you': {
    title: 'Needs you',
    blurb: 'Blocked until you answer',
    tone: 'var(--warning)',
  },
  working: {
    title: 'Working',
    blurb: 'Running right now',
    tone: 'var(--success)',
  },
  idle: {
    title: 'Idle',
    blurb: 'Nothing pending',
    tone: 'var(--ink-faint)',
  },
};

/** What, specifically, a "needs you" card is blocked on. */
export type BlockedReason = 'question' | 'approval' | 'interrupted';

export const BLOCKED_META: Record<BlockedReason, { label: string; icon: string }> = {
  question: { label: 'Asked you a question', icon: '💬' },
  approval: { label: 'Waiting for approval', icon: '🔒' },
  interrupted: { label: 'Stopped part-way', icon: '⏸' },
};

/**
 * Did this run stop part-way and stay that way?
 *
 * An interrupted reply is the quietest failure the app has: the transcript
 * simply ends, and unless you open the chat you never learn it did not finish.
 * On the board it is a card that needs you, because resuming it is a decision
 * only you can make.
 */
export function isStalled(messages: ChatMessage[]): boolean {
  const last = messages[messages.length - 1];
  return !!last && last.role === 'assistant' && !!last.interrupted;
}

/** The lane a chat sits in, and why when the answer is "it needs you". */
export function sessionLane(input: {
  running: boolean;
  pending?: PendingInput;
  /** The transcript, or, from a summary, whether it already ends stalled. */
  messages?: ChatMessage[];
  stalled?: boolean;
}): { lane: SessionLane; blocked?: BlockedReason } {
  // A secret the agent asked for (#2594) waits on the user's answer as a question does.
  if (input.pending?.question || input.pending?.secret) return { lane: 'needs-you', blocked: 'question' };
  if (input.pending?.approval) return { lane: 'needs-you', blocked: 'approval' };
  // Running outranks a stalled *earlier* turn: a chat that is working again has
  // moved past whatever stopped it, and reading it as blocked would park a live
  // agent in a lane that asks the user to do something about it.
  if (input.running) return { lane: 'working' };
  if (input.stalled ?? isStalled(input.messages ?? [])) return { lane: 'needs-you', blocked: 'interrupted' };
  return { lane: 'idle' };
}

