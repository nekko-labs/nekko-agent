/**
 * Whether someone is typing in this window right now. Decoration that costs
 * layout (a card gliding across the Agents panel) waits its turn: the change
 * itself still lands, only its motion is left out.
 */
export const TYPING_PAUSE_MS = 1000;

let lastKeyAt = -Infinity;

/** An editor, however deep in it the event started. */
function isEditor(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('textarea, input, [contenteditable]:not([contenteditable="false"])');
}

if (typeof document !== 'undefined') {
  // `input` as well as `keydown`: dictation and IMEs type without keys.
  const note = (e: Event) => { if (isEditor(e.target)) lastKeyAt = performance.now(); };
  document.addEventListener('keydown', note, { capture: true, passive: true });
  document.addEventListener('input', note, { capture: true, passive: true });
}

export function typingNow(now = performance.now()): boolean {
  return now - lastKeyAt < TYPING_PAUSE_MS;
}
