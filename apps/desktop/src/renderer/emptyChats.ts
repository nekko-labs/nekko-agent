import type { SessionSummary } from '@nekko-agent/shared';
import { isArchived } from '@nekko-agent/shared';

/**
 * Chats nobody touched. New chat creates a session in the engine straight away
 * (the window needs an id), so a click that leads nowhere would leave a "Draft"
 * behind for good. A chat is untouched while nothing was ever sent, nothing
 * is typed or attached in its composer, and it carries nothing the user or an
 * automation set up. Once it is touched it is an ordinary chat.
 */

/** A leftover from an earlier run is only swept once it is this old, so a chat just started elsewhere (a phone, another window) is left alone. */
export const STALE_EMPTY_CHAT_MS = 60 * 60 * 1000;

/** How long after a chat closes we wait before looking again: the composer parks its draft as it unmounts. */
export const EMPTY_CHAT_SETTLE_MS = 1500;

/** True when the chat has no content and nothing set up on it. Conservative: anything unusual counts as touched. */
export function isUntouchedChat(s: SessionSummary): boolean {
  return (
    s.messageCount === 0 &&
    s.exchangeCount === 0 &&
    !isArchived(s) &&
    !s.hasComposerDraft &&
    !s.pinned &&
    !s.tags?.length &&
    !s.chatGroup &&
    !s.queue?.length &&
    !s.activeRun &&
    !s.attachedPaths?.length &&
    !s.taskId &&
    !s.parentSessionId &&
    !s.workflowRunId &&
    !s.trainingRunId &&
    !s.unattended &&
    !s.claudeCodeSubagent &&
    !s.claudeCodeSessionId &&
    !s.acpSessionId &&
    !s.gitStackParent &&
    !(s.gitWorktrees && Object.keys(s.gitWorktrees).length) &&
    !s.sandbox &&
    !s.imageCount
  );
}

export interface EmptyChatSweepInput {
  sessions: readonly SessionSummary[];
  /** Chats shown in a window or pane right now: never deleted from under the user. */
  openIds: ReadonlySet<string>;
  /** Chats with unsent text, pictures or files parked in their composer. */
  draftIds: ReadonlySet<string>;
  /** Chats running or waiting on the user. */
  busyIds: ReadonlySet<string>;
  /** Limit the sweep to these chats (the ones just closed); omitted means all. */
  only?: ReadonlySet<string>;
  /** Skip chats newer than STALE_EMPTY_CHAT_MS. */
  staleOnly?: boolean;
  now?: number;
}

/** The ids of untouched chats safe to delete. */
export function emptyChatsToDelete(input: EmptyChatSweepInput): string[] {
  const { sessions, openIds, draftIds, busyIds, only, staleOnly, now = Date.now() } = input;
  return sessions
    .filter((s) =>
      (!only || only.has(s.id)) &&
      !openIds.has(s.id) &&
      !draftIds.has(s.id) &&
      !busyIds.has(s.id) &&
      isUntouchedChat(s) &&
      (!staleOnly || now - s.updatedAt >= STALE_EMPTY_CHAT_MS),
    )
    .map((s) => s.id);
}

/** The chat ids that were open in `prev` and are not in `next`. */
export function closedChatIds(prev: ReadonlySet<string>, next: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const id of prev) if (!next.has(id)) out.add(id);
  return out;
}
