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
const MAX_FOLLOW_UPS = 3;
const FOLLOW_UP_CHARS = 120;

type ReplyFollowUp = { kind: 'unfinished' | 'suggestion'; text: string };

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
  /** Bounded excerpts from the final reply, supplied by the opt-in desktop list or derived locally. */
  replyFollowUps?: ReplyFollowUp[];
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

// Keep the line grammar and selection rules in sync with nekko-store/src/summary.rs.
const FOLLOW_UP_HEADER = /^(?:(unfinished work \/ release blockers|(?:remaining|unfinished)(?: work| tasks?)?|work remaining|still to do|blocked(?: on)?|(?:release )?blockers?)|(?:optional )?next step(?:s|\(s\))?|what['’]s next|suggested next steps?|follow[- ]ups?|choices|options)[ \t]*(?:(?:[:?\u2013\u2014]| -)(.*))?$/i;
const BOLD_LEAD = /^(?:\*\*|__)([^*_]+)(?:\*\*|__)/;
const HEADING = /^#{1,6}[ \t]+/;
const LIST_ITEM = /^(?:[-*+]|[0-9]{1,3}[.)])[ \t]+(?:\[([ xX])\][ \t]+)?/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;
// Match only the opener; never scan the entire suffix for each candidate sentence.
const OFFER_PREFIX = /(^|[.!?][ \t]+)(?:if you(?:['’]d like| want| prefer),?[ \t]+i can|i can also|(?:would you like|want) me to|let me know if you(?:['’]d like| want) me to)[ \t]./i;
const EMPTY_ITEM = /^(?:none\b|n\/?a[.!]?$|not (?:applicable|blocked)\b|nothing\b|no (?:next steps?|(?:known )?blockers?|follow[- ]ups?|action needed|work remaining|(?:remaining|unfinished|pending) (?:work|tasks?)|further (?:work|action|steps?))\b|all (?:done|complete)\b)/i;

function addFollowUp(items: ReplyFollowUp[], kind: ReplyFollowUp['kind'], line: string) {
  const text = line.trim().replace(/^(?:\*\*|__)(.*)(?:\*\*|__)$/, '$1').trim().replace(/\s+/g, ' ');
  if (!text || /^[`<>]/.test(text) || EMPTY_ITEM.test(text)) return;
  const short = text.length > FOLLOW_UP_CHARS
    ? `${text.slice(0, FOLLOW_UP_CHARS).replace(/[\uD800-\uDBFF]$/, '')}…`
    : text;
  if (items.length < MAX_FOLLOW_UPS && !items.some((item) => item.kind === kind && item.text === short)) {
    items.push({ kind, text: short });
  }
}

function finalReplyFollowUps(session: Session): ReplyFollowUp[] {
  if (session.archivedAt != null || session.activeRun != null) return [];
  // Do not fall back past a new prompt, tool call/result or interrupted reply.
  let i = session.messages.length - 1;
  while (session.messages[i]?.role === 'system' && !session.messages[i].compaction) i--;
  const reply = session.messages[i];
  if (reply?.role !== 'assistant' || reply.phase === 'commentary' || reply.interrupted ||
      reply.toolCalls?.length || reply.compaction || session.turnFailure?.afterMessageId === reply.id) return [];

  const items: ReplyFollowUp[] = [];
  let section: ReplyFollowUp['kind'] | undefined;
  let allowProse = false;
  let fence: { marker: string; choices?: ReplyFollowUp[] } | undefined;
  for (const raw of reply.content.split(/[\r\n\u2028\u2029]/)) {
    if (/^(?: {4}| {0,3}\t)/.test(raw)) continue; // Indented code.
    const line = raw.trim();
    if (!line) continue;
    const marker = FENCE.exec(line);
    const item = LIST_ITEM.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence.marker) && !marker[2].trim()) {
        for (const choice of fence.choices ?? []) addFollowUp(items, choice.kind, choice.text);
        fence = undefined;
      } else if (fence.choices && item) {
        addFollowUp(fence.choices, 'suggestion', line.slice(item[0].length));
      }
    } else if (marker) {
      fence = { marker: marker[1], ...(marker[2].trim().toLowerCase() === 'choices' ? { choices: [] } : {}) };
      section = undefined;
    } else if (item?.[1]?.toLowerCase() !== 'x') {
      const body = line.slice(item?.[0].length ?? 0);
      if (/^[`<>]/.test(body)) {
        if (!item) section = undefined;
        continue;
      }
      const heading = body.replace(HEADING, '').replace(BOLD_LEAD, '$1');
      const header = FOLLOW_UP_HEADER.exec(heading);
      if (header) {
        section = header[1] ? 'unfinished' : 'suggestion';
        allowProse = !header[2];
        if (header[2]) addFollowUp(items, section, header[2]);
      } else {
        const offer = OFFER_PREFIX.exec(heading);
        if (offer) addFollowUp(items, 'suggestion', heading.slice(offer.index + offer[1].length));
        else if (section && (item || (allowProse && heading === body))) addFollowUp(items, section, body);
        if (!item) section = undefined;
        allowProse = false;
      }
    }
    if (items.length >= MAX_FOLLOW_UPS) break;
  }
  return items;
}

/** Work a shareable session summary out of its transcript. */
export function summarizeSession(session: Session): SessionSummary {
  return buildSummary(session, false);
}

/** For desktop updates that already have the transcript. Render excerpts as text; do not forward them. */
export function summarizeSessionWithReplyFollowUps(session: Session): SessionSummary {
  return buildSummary(session, true);
}

function buildSummary(session: Session, includeReplyFollowUps: boolean): SessionSummary {
  const { messages, replyFollowUps: _ignored, ...rest } = session as Session & Pick<SessionSummary, 'replyFollowUps'>;
  const replyFollowUps = includeReplyFollowUps ? finalReplyFollowUps(session) : [];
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
    ...(!replyFollowUps.length ? {} : { replyFollowUps }),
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
