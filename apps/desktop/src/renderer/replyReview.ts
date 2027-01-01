import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { ReplyMark, SessionSummary } from '@nekko-agent/shared';

const PREFIX = 'nekko.replyReview.';
const START = PREFIX + 'startedAt';
const memory = new Map<string, string>();
const changes = new EventTarget();

function get(key: string): string | null {
  try { return localStorage.getItem(key) ?? memory.get(key) ?? null; }
  catch { return memory.get(key) ?? null; }
}

function set(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { memory.set(key, value); }
  changes.dispatchEvent(new Event(key));
}

// Existing chats shouldn't all become unread when a user first gets this feature.
function initializeReview() {
  const saved = Number(get(START));
  if (!(saved > 0 && Number.isFinite(saved))) set(START, String(Date.now()));
}

// Import existing local receipts once per renderer, never another computer’s qualified IDs.
let migrated = false;
export function reviewMigration() {
  initializeReview();
  const start = Number(get(START));
  if (migrated) return { start };
  const seen: Record<string, unknown> = Object.create(null);
  const prefix = PREFIX + 'seen.';
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix) || key.startsWith(prefix + '@')) continue;
      try { seen[key.slice(prefix.length)] = JSON.parse(get(key) ?? 'null'); } catch { /* malformed stamp */ }
    }
    migrated = true;
  } catch { /* storage disabled */ }
  return { start, seen };
}

export function latestReviewReply(chat?: Pick<SessionSummary, 'latestReply' | 'incognito' | 'archivedAt'> | null): ReplyMark | undefined {
  if (!chat || chat.incognito || chat.archivedAt) return;
  const reply = chat.latestReply;
  return reply && !reply.interrupted ? reply : undefined;
}

const replyStamp = (reply: ReplyMark) => JSON.stringify([reply.at, reply.id]);

export function useReplyNeedsReview(sessionId?: string, reply?: ReplyMark) {
  const key = PREFIX + 'seen.' + sessionId;
  const stamp = reply && replyStamp(reply);
  const replyAt = reply?.at;
  useEffect(initializeReview, []);
  const subscribe = useCallback((notify: () => void) => {
    if (!stamp) return () => {};
    const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === START || event.key === null) notify(); };
    changes.addEventListener(key, notify);
    changes.addEventListener(START, notify);
    window.addEventListener('storage', onStorage);
    return () => {
      changes.removeEventListener(key, notify);
      changes.removeEventListener(START, notify);
      window.removeEventListener('storage', onStorage);
    };
  }, [key, stamp]);
  const snapshot = useCallback(() => {
    if (!stamp || replyAt === undefined) return false;
    const start = Number(get(START));
    return (reply?.needsReview ?? (start > 0 && replyAt >= start)) && get(key) !== stamp;
  }, [key, stamp, replyAt, reply?.needsReview]);
  return useSyncExternalStore(subscribe, snapshot, () => false);
}

export function markReplyViewed(sessionId: string, reply: ReplyMark) {
  const key = PREFIX + 'seen.' + sessionId;
  const stamp = replyStamp(reply);
  if (get(key) === stamp) return;
  set(key, stamp);
  void window.nekko?.markReplyViewed?.(sessionId, { at: reply.at, id: reply.id }).catch(() => {
    // A disconnected or read-only peer can still keep its own receipt.
  });
}

/** Implicit viewport also clips against the transcript's overflow and the wall. */
export function observeReviewReply(el: Element, onView: () => void) {
  if (typeof IntersectionObserver === 'undefined') return;
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  const active = () => doc.visibilityState === 'visible' && doc.hasFocus();
  let observer: IntersectionObserver | undefined;
  const refresh = () => {
    observer?.disconnect();
    observer = undefined;
    if (!active()) return;
    const current = observer = new IntersectionObserver(([entry]) => {
      if (observer !== current || !active() || !entry?.isIntersecting) return;
      if (entry.intersectionRect.width <= 0 || entry.intersectionRect.height <= 0) return;
      current.disconnect();
      onView();
    }, { threshold: [0, 0.001] });
    current.observe(el);
  };
  refresh();
  win?.addEventListener('focus', refresh);
  win?.addEventListener('blur', refresh);
  doc.addEventListener('visibilitychange', refresh);
  return () => {
    observer?.disconnect();
    observer = undefined;
    win?.removeEventListener('focus', refresh);
    win?.removeEventListener('blur', refresh);
    doc.removeEventListener('visibilitychange', refresh);
  };
}
