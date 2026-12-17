/**
 * How fast each chat is using tokens, for the activity row's "tok/min".
 *
 * Every engine sends a `call_usage` event as a model call streams (Claude Code
 * included, which otherwise reports usage only when its turn ends). One
 * app-wide listener folds them per chat, whether or not a pane is open, the
 * way `liveRuns.ts` folds the rest of a turn. Everything a model call sent and
 * received counts: new input, cache reads, cache writes and output, since that
 * is what a plan meters. A chat's rate includes its sub-agents' child chats.
 *
 * The last ten minutes are kept call by call; older calls fold into whole
 * minutes, kept for a day, so a long reply's total stays right. Nothing is
 * pushed to React: the live row already redraws twice a second while a reply
 * runs, and reads `tokenRate` as it does.
 */

import type { AgentEvent } from '@nekko-agent/shared';

export const RATE_WINDOW_MS = 60_000;
export const HISTORY_MS = 10 * 60_000;
export const HISTORY_BARS = 20;
const KEEP_MS = 24 * 60 * 60_000;

interface Sample { at: number; tokens: number; cached: number }
interface Chat { recent: Sample[]; minutes: Map<number, { tokens: number; cached: number }> }

const chats = new Map<string, Chat>();

function fold(chat: Chat, now: number) {
  const cutoff = now - HISTORY_MS;
  let i = 0;
  while (i < chat.recent.length && chat.recent[i].at < cutoff) {
    const s = chat.recent[i++];
    const key = Math.floor(s.at / 60_000);
    const m = chat.minutes.get(key) ?? { tokens: 0, cached: 0 };
    m.tokens += s.tokens;
    m.cached += s.cached;
    chat.minutes.set(key, m);
  }
  if (i) chat.recent.splice(0, i);
  const oldest = Math.floor((now - KEEP_MS) / 60_000);
  for (const key of chat.minutes.keys()) if (key < oldest) chat.minutes.delete(key);
}

/** Count one model call's tokens against its chat. */
export function recordCallUsage(e: Extract<AgentEvent, { type: 'call_usage' }>, now = Date.now()) {
  const cached = e.cacheReadTokens || 0;
  const tokens = (e.inputTokens || 0) + cached + (e.cacheWriteTokens || 0) + (e.outputTokens || 0);
  if (tokens <= 0) return;
  let chat = chats.get(e.sessionId);
  if (!chat) chats.set(e.sessionId, (chat = { recent: [], minutes: new Map() }));
  chat.recent.push({ at: now, tokens, cached });
  fold(chat, now);
}

export interface TokenRate {
  /** Tokens in the last minute. */
  perMin: number;
  /** Tokens per bar over the last ten minutes, oldest first. */
  bars: number[];
  /** Since `since`: every token, and how many of them were cache reads. */
  total: number;
  cached: number;
  /** Sub-agent chats (every id after the first) that used tokens since `since`. */
  subagents: number;
}

/** The rate of a chat and its sub-agents (`ids`), as of `now`. */
export function tokenRate(ids: readonly string[], now: number, since: number): TokenRate {
  const bars = new Array<number>(HISTORY_BARS).fill(0);
  const barMs = HISTORY_MS / HISTORY_BARS;
  let perMin = 0, total = 0, cached = 0, subagents = 0;
  for (const [n, id] of ids.entries()) {
    const chat = chats.get(id);
    if (!chat) continue;
    const before = total;
    for (const s of chat.recent) {
      if (s.at > now - RATE_WINDOW_MS) perMin += s.tokens;
      const bar = HISTORY_BARS - 1 - Math.floor((now - s.at) / barMs);
      if (bar >= 0 && bar < HISTORY_BARS) bars[bar] += s.tokens;
      if (s.at >= since) { total += s.tokens; cached += s.cached; }
    }
    for (const [key, m] of chat.minutes) {
      if (key * 60_000 >= since) { total += m.tokens; cached += m.cached; }
    }
    if (n > 0 && total > before) subagents++;
  }
  return { perMin, bars, total, cached, subagents };
}

/** A chat and every chat below it (its sub-agents and theirs). */
export function chatFamily(rootId: string, sessions: readonly { id: string; parentSessionId?: string }[]): string[] {
  const ids = [rootId];
  const seen = new Set(ids);
  for (let i = 0; i < ids.length; i++) {
    for (const s of sessions) {
      if (s.parentSessionId === ids[i] && !seen.has(s.id)) { seen.add(s.id); ids.push(s.id); }
    }
  }
  return ids;
}

type Family = readonly { id: string; parentSessionId?: string }[];

/** The top chat above `id` (itself when it has no parent), safe against a loop in the links. */
export function rootChat(id: string, sessions: Family): string {
  const parent = new Map(sessions.map((s) => [s.id, s.parentSessionId]));
  const seen = new Set<string>();
  let at = id;
  while (!seen.has(at)) {
    seen.add(at);
    const up = parent.get(at);
    if (!up) return at;
    at = up;
  }
  return at;
}

/** One top-level chat's rate, its sub-agents counted in it. */
export interface ChatUsage {
  id: string;
  perMin: number;
  /** Its sub-agent chats that used tokens in the last minute. */
  subagents: number;
}

/**
 * Every chat that used tokens in the last minute, sub-agents folded into the
 * chat that started them, fastest first: the Running monitor's Usage section,
 * the monitor chip's total and the heavy-use watch all read this.
 */
export function chatUsage(now: number, sessions: Family): ChatUsage[] {
  const byRoot = new Map<string, ChatUsage>();
  for (const [id, chat] of chats) {
    let perMin = 0;
    for (let i = chat.recent.length - 1; i >= 0 && chat.recent[i].at > now - RATE_WINDOW_MS; i--) perMin += chat.recent[i].tokens;
    if (perMin <= 0) continue;
    const root = rootChat(id, sessions);
    const row = byRoot.get(root) ?? { id: root, perMin: 0, subagents: 0 };
    row.perMin += perMin;
    if (root !== id) row.subagents++;
    byRoot.set(root, row);
  }
  return [...byRoot.values()].sort((a, b) => b.perMin - a.perMin);
}

/** Start the app-wide listener (App.tsx, beside `startLiveRuns`). */
export function startTokenRate(): () => void {
  return window.nekko.onAgentEvent((e: AgentEvent) => { if (e.type === 'call_usage') recordCallUsage(e); });
}

/** Tests only. */
export function resetTokenRate() {
  chats.clear();
}
