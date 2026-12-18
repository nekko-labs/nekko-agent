/**
 * A chat as the app's lists see it: every field of the session except its
 * transcript, plus the handful of facts those lists used to dig out of the
 * transcript themselves.
 *
 * `listSessions` used to hand the renderer every message of every chat on each
 * refresh, which is megabytes over IPC and a full JSON parse per chat, all to
 * draw a sidebar. The sidebar, the Agent board board, the sub-agent rail and
 * the insights need a count, a first prompt and a last reply, so the host
 * works those out once, when a chat is written, and lists ship this instead.
 * A chat's full transcript is still one `getSession` away.
 */

import type { ChatMessage, Session } from './chat.js';
import { estimateTranscriptTokens } from './context.js';
import { collectSessionPrUrls } from './pr.js';
import { isStalled } from './session-board.js';

/**
 * The newest reply that said something (text or a picture), by its id and time
 * only: what the window marks as read once it has been seen (replyReview.ts).
 */
export interface ReplyMark {
  id: string;
  at: number;
  /** The reply was cut off part-way. */
  interrupted?: true;
  /** The owning computer’s decision, absent on older engines. */
  needsReview?: boolean;
}

/** The first prompt is kept this long, which is plenty to tell what a chat is for. */
const FIRST_PROMPT_CHARS = 2_000;
const LAST_REPLY_CHARS = 200;

/** A session's own fields, which a summary and a full session both carry. */
export type SessionMeta = Omit<Session, 'messages'>;

/**
 * Where a chat is in the agent loop, as the Agents panel groups it. Reading and
 * changing are one phase, `building`; engines from before that still send
 * `exploring`, which the panel files under Building.
 */
export type LoopPhase = 'building' | 'verifying' | 'shipping';

export interface SessionSummary extends SessionMeta {
  /** The chat host is holding an unsent composer draft. Absence means none known. */
  hasComposerDraft?: boolean;
  /** Armed watches, including ones due while the chat is busy. Supplied by the host. */
  activeWatchCount?: number;
  /** Background tasks of its Claude Code that are watching something for the chat. Supplied by the host. */
  backgroundWatchCount?: number;
  /** Messages in the transcript, every role included. */
  messageCount: number;
  /** User and assistant messages only: the exchange a card counts. */
  exchangeCount: number;
  /** The first user message (capped): what the chat was started to do. */
  firstUserText?: string;
  /** The newest non-empty assistant reply, whitespace folded and capped. */
  lastReplyText?: string;
  /** When the newest assistant message landed. */
  lastReplyAt?: number;
  /** Estimated tokens the transcript takes when replayed to the model. */
  transcriptTokens: number;
  /** The last reply was cut off part-way and nothing has resumed it. */
  stalled: boolean;
  /**
   * The newest reply that said something. It replaced `recentTurns`, eight
   * turns of up to 4,000 characters each, which was over half the list (17 MB
   * on 2,200 chats) though only this reply's id and time were ever read.
   */
  latestReply?: ReplyMark;
  /** Pull requests referenced anywhere in the chat (text or tool output). */
  prUrls: string[];
  /** Pictures an image chat has made. */
  imageCount: number;
  /** Named by the chat's latest telling tool call. Supplied by the engine (`phase.rs`). */
  phase?: LoopPhase;
  /**
   * The chat ran `git commit` or `git push` itself. Only such a chat (or one in
   * its own worktree) shows the PR of the branch its folder is on. Supplied by
   * the engine (`phase.rs::wrote_git`); absent means no.
   */
  gitWrites?: boolean;
}

const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** A summary's `ReplyMark`: the newest assistant message with text or a generated picture. */
export function latestReplyMark(messages: ChatMessage[]): ReplyMark | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'assistant') continue;
    if (!m.content.trim() && !(m.images?.length && m.generated)) continue;
    return { id: m.id, at: m.createdAt, ...(m.interrupted ? { interrupted: true as const } : {}) };
  }
}

/** Work a session's summary out of its transcript. */
export function summarizeSession(session: Session): SessionSummary {
  const { messages, ...rest } = session;
  const latestReply = latestReplyMark(messages);
  let exchangeCount = 0;
  let firstUser: ChatMessage | undefined;
  let lastReply: ChatMessage | undefined;
  let lastReplyAt: number | undefined;
  for (const m of messages) {
    if (m.role === 'user' || m.role === 'assistant') exchangeCount++;
    if (!firstUser && m.role === 'user') firstUser = m;
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'assistant') continue;
    if (lastReplyAt === undefined) lastReplyAt = m.createdAt;
    if (m.content.trim()) { lastReply = m; break; }
  }
  return {
    ...rest,
    messageCount: messages.length,
    exchangeCount,
    ...(firstUser ? { firstUserText: cap(firstUser.content, FIRST_PROMPT_CHARS) } : {}),
    ...(lastReply ? { lastReplyText: cap(lastReply.content.trim().replace(/\s+/g, ' '), LAST_REPLY_CHARS) } : {}),
    ...(lastReplyAt !== undefined ? { lastReplyAt } : {}),
    transcriptTokens: estimateTranscriptTokens(messages),
    stalled: isStalled(messages),
    ...(latestReply ? { latestReply } : {}),
    prUrls: collectSessionPrUrls(messages),
    imageCount: messages.reduce((n, m) => n + (m.role === 'assistant' && m.generated ? m.images?.length ?? 0 : 0), 0),
  };
}

/**
 * One chat's searchable text, as `sessions:finderText` serves it to the chat
 * finder and the command palette: user and assistant messages with their text
 * (and a skill's input), and of a tool call only its name and the two
 * arguments that can name a file. No pictures, videos, reasoning or tool
 * output. Fields the file lacked or held in another shape are `null`.
 */
export interface FinderChatText {
  id: string | null;
  title: string;
  updatedAt: number | null;
  workspaceId?: string | null;
  /** The saved skills the chat always runs (`Session.approachSkills`). */
  approachSkills?: string[];
  /** Only the primary folder's checkout, the one links resolve against. */
  gitWorktrees?: Record<string, { path: string }>;
  messages: Array<{
    id: string | null;
    role: 'user' | 'assistant';
    content: string;
    createdAt: number | null;
    /** `names`: every skill that ran, in order (the usage count). */
    skill?: { input: string; names?: string[] };
    toolCalls?: Array<{ name: string; input: { path?: string; file_path?: string } }>;
  }>;
}
