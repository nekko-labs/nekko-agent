import type { Session, SessionSummary } from '@nekko-agent/shared';
import { isRemoteChat, readNewest } from './chatPages.js';

/**
 * Transcripts of the chats opened most recently, kept in memory so opening one
 * of them again paints from here at once and revalidates in the background
 * (stale-while-revalidate), instead of waiting on a fetch and a parse.
 *
 * Bounded in both directions: at most MAX_CHATS chats, and about MAX_BYTES of
 * message text between them, so the warm set has a fixed ceiling however long
 * the app runs. The chat asked for last always stays, even on its own over
 * the byte budget: evicting the one you are looking at would be pointless.
 */
export const MAX_CHATS = 8;
export const MAX_BYTES = 24 * 1024 * 1024;

const cache = new Map<string, { session: Session; bytes: number }>();
let totalBytes = 0;

/** Rough in-memory size of a transcript's text (UTF-16, two bytes a character). */
export function transcriptBytes(session: Session): number {
  let chars = 0;
  for (const m of session.messages) {
    chars += m.content.length + (m.reasoning?.length ?? 0) + (m.toolResult?.output.length ?? 0);
    if (m.images) for (const img of m.images) chars += img.length;
    // Screenshots a tool returned: usually most of a long agent chat's bytes,
    // and left out before, so eight cached chats could hold far past the budget.
    if (m.toolResult?.images) for (const img of m.toolResult.images) chars += img.length;
  }
  return chars * 2;
}

function evict(keep: string): void {
  for (const [id, entry] of cache) {
    if (cache.size <= MAX_CHATS && totalBytes <= MAX_BYTES) return;
    if (id === keep) continue;
    cache.delete(id);
    totalBytes -= entry.bytes;
  }
}

/** A cached transcript, marked as most recently used. */
export function getCachedSession(id: string): Session | undefined {
  const hit = cache.get(id);
  if (!hit) return undefined;
  cache.delete(id);
  cache.set(id, hit);
  return hit.session;
}

/** A cached transcript, without marking it as used: for a pass over many chats. */
export function peekCachedSession(id: string): Session | undefined {
  return cache.get(id)?.session;
}

/** Remember a transcript (the newest copy wins). */
export function putCachedSession(session: Session): void {
  const prev = cache.get(session.id);
  if (prev?.session === session) {
    getCachedSession(session.id);
    return;
  }
  if (prev) {
    cache.delete(session.id);
    totalBytes -= prev.bytes;
  }
  const bytes = transcriptBytes(session);
  cache.set(session.id, { session, bytes });
  totalBytes += bytes;
  evict(session.id);
}

export function dropCachedSession(id: string): void {
  const prev = cache.get(id);
  if (!prev) return;
  cache.delete(id);
  totalBytes -= prev.bytes;
}

/** Fetch a transcript from the host and cache it. One on another computer: its newest page, joined to the older ones held. */
export async function loadSession(id: string): Promise<Session | null> {
  const s = isRemoteChat(id) ? await readNewest(id, cache.get(id)?.session ?? null) : await window.nekko.getSession(id);
  if (s) putCachedSession(s);
  else dropCachedSession(id);
  return s;
}

/** What a summary carries beyond a session's own fields (session-summary.ts). */
const SUMMARY_ONLY = new Set<string>([
  'activeWatchCount', 'backgroundWatchCount', 'messageCount', 'exchangeCount', 'firstUserText', 'lastReplyText',
  'lastReplyAt', 'transcriptTokens', 'stalled', 'latestReply', 'prUrls', 'imageCount', 'phase',
]);

const sameValue = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * A session carrying the fields its summary has now (a new plan, a fresh title,
 * a cleared notice), with its own transcript kept: the summary is every field
 * of the chat except `messages`, so a change to the record alone needs no
 * transcript fetch. Null when the summary counts a different number of messages
 * than this copy holds and its computer left out (`omittedMessages`), since then the transcript changed too and has to be
 * read; so too when its notice is under a message this copy does not hold (one replaced in place).
 * The same object comes back when nothing differs.
 */
export function withSummaryFields(session: Session, summary: SessionSummary): Session | null {
  if (summary.messageCount !== session.messages.length + (session.omittedMessages ?? 0)) return null;
  const under = summary.turnFailure?.afterMessageId;
  if (under && under !== session.turnFailure?.afterMessageId && !session.messages.some((m) => m.id === under)) return null;
  const next: Record<string, unknown> = { ...session };
  let changed = false;
  for (const [key, value] of Object.entries(summary)) {
    if (SUMMARY_ONLY.has(key) || key === 'messages') continue;
    if (!sameValue(next[key], value)) { next[key] = value; changed = true; }
  }
  for (const key of Object.keys(session)) {
    if (key === 'messages' || key === 'omittedMessages' || key === 'earlierPages' || SUMMARY_ONLY.has(key) || key in summary) continue;
    delete next[key];
    changed = true;
  }
  return changed ? next as unknown as Session : session;
}

/** What is cached right now, oldest first. Tests and diagnostics. */
export function cachedSessionIds(): string[] {
  return [...cache.keys()];
}

export function cachedBytes(): number {
  return totalBytes;
}

/** Tests only. */
export function __resetSessionCache(): void {
  cache.clear();
  totalBytes = 0;
}

/** A reply may link back to a file supplied as input. Do not treat that file as generated output. */
export function isAttachedFile(path: string, sessionId?: string): boolean {
  const normalize = (p: string) => p.replaceAll('\\', '/').toLowerCase();
  const target = normalize(path);
  const matches = (id: string) => cache.get(id)?.session.attachedPaths?.some(p => normalize(p) === target) === true;
  return sessionId ? matches(sessionId) : cachedSessionIds().some(matches);
}
