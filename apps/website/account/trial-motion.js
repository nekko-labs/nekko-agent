/**
 * Motion and focus helpers for the trial step. Small, quiet and honouring
 * Reduce Motion (the CSS drops movement; the waits here drop to zero).
 */

export function reducedMotion() {
  try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

export function wait(ms) {
  return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}

/**
 * Replace a button's label with `text` (a spinner while working, a check once done).
 * Returns a function that puts the old label back.
 */
export function pressLabel(button, text, done = false) {
  if (!button.__ts_label) button.__ts_label = [...button.childNodes];
  const mark = document.createElement('span');
  mark.className = done ? 'ts-done-mark' : 'ts-spinner';
  mark.setAttribute('aria-hidden', 'true');
  if (done) mark.textContent = '✓';
  const word = document.createElement('span');
  word.className = 'ts-press-label';
  word.textContent = text;
  button.replaceChildren(mark, word);
  button.classList.add('ts-pressed');
  button.classList.toggle('ts-done', done);
  return () => {
    if (button.__ts_label) button.replaceChildren(...button.__ts_label);
    button.classList.remove('ts-pressed', 'ts-done');
    delete button.__ts_label;
  };
}

/** Move focus to a result so it is read. Nothing happens for a missing element. */
export function focusResult(node) {
  if (!node || typeof node.focus !== 'function') return;
  if (!node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1');
  node.focus({preventScroll: false});
}
