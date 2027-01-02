import { useCallback, useSyncExternalStore } from 'react';
import { useStore } from './store.js';
import { voiceListener } from './voiceActions.js';

// Which chat the words land in follows the focused chat, so both are watched. The level
// changes many times a second; the boolean keeps it from drawing the chat each time.
const subscribe = (fn: () => void) => {
  const offs = [voiceListener.subscribe(fn), useStore.subscribe(fn)];
  return () => offs.forEach(off => off());
};

/** Whether words for this chat are still being said or turned into text. */
export function useDictatingIn(sessionId: string): boolean {
  const read = useCallback(() => voiceListener.dictatingIn(sessionId), [sessionId]);
  return useSyncExternalStore(subscribe, read, read);
}
