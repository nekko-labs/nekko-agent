import { useStore } from './store.js';
import { typingNow } from './typingNow.js';

/** How long the chat list may wait for a pause in typing. Statuses don't wait: they come from the events themselves. */
export const TYPING_WAIT_MAX_MS = 2000;
const TYPING_RECHECK_MS = 250;

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

let next: Promise<void> | null = null;

/**
 * Read the chat list again because an agent changed something. The read is the
 * whole list, parsed and compared on the thread a keystroke needs, and one
 * event used to start one read per open window. Calls made before the read
 * starts share it, so it always answers with a list newer than the call.
 */
export function refreshSessionsSoon(): Promise<void> {
  return (next ??= (async () => {
    const asked = Date.now();
    await Promise.resolve();
    while (typingNow() && Date.now() - asked < TYPING_WAIT_MAX_MS) await wait(TYPING_RECHECK_MS);
    next = null;
    await useStore.getState().refreshSessions();
  })());
}
