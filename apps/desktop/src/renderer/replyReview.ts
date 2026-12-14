import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { SessionSummary, TurnExcerpt } from '@nekko-agent/shared';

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

export function latestReviewReply(chat?: Pick<SessionSummary, 'recentTurns' | 'incognito' | 'archivedAt'> | null): TurnExcerpt | undefined {
  if (!chat || chat.incognito || chat.archivedAt) return;
  for (let i = (chat.recentTurns?.length ?? 0) - 1; i >= 0; i--) {
    const turn = chat.recentTurns[i];
    if (turn.role === 'assistant') return turn.interrupted ? undefined : turn;
  }
}

const replyStamp = (reply: TurnExcerpt) => JSON.stringify([reply.at, reply.id]);

export function useReplyNeedsReview(sessionId?: string, reply?: TurnExcerpt) {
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
    return start > 0 && replyAt >= start && get(key) !== stamp;
  }, [key, stamp, replyAt]);
  return useSyncExternalStore(subscribe, snapshot, () => false);
}

export function markReplyViewed(sessionId: string, reply: TurnExcerpt) {
  const key = PREFIX + 'seen.' + sessionId;
  const stamp = replyStamp(reply);
  if (get(key) !== stamp) set(key, stamp);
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
