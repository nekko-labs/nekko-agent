import { startTransition, useLayoutEffect, useState } from 'react';
import type { SessionSummary } from '@nekko-agent/shared';
import { useStore } from './store.js';
import { typingNow } from './typingNow.js';

/** The same chats, whatever changed about them or their order. */
export function sameChats(a: readonly SessionSummary[], b: readonly SessionSummary[]): boolean {
  if (a.length !== b.length) return false;
  const ids = new Set(a.map((s) => s.id));
  return b.every((s) => ids.has(s.id));
}

/**
 * The chat list for the Agents board and panel. A store subscription always
 * renders at once, so a chat finishing elsewhere held up the next keystroke;
 * here such a change waits behind typing (see `calmly`). A chat added or
 * removed is applied at once: the wall drops windows whose chat isn't listed.
 */
export function useCalmSessions(): SessionSummary[] {
  const [list, setList] = useState(() => useStore.getState().sessions);
  useLayoutEffect(() => {
    let last = list;
    const take = () => {
      const next = useStore.getState().sessions;
      if (next === last) return;
      const later = typingNow() && sameChats(last, next);
      last = next;
      if (later) startTransition(() => setList(next));
      else setList(next);
    };
    take(); // whatever changed between the first render and this subscription
    return useStore.subscribe(take);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return list;
}
