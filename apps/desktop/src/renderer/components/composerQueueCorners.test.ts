import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cssRule, stylesheet } from '../tests/css.js';

// The queued follow-ups block is the top row of an agent window's composer.
// Square, its fill painted over the composer's rounded border at both top corners.
describe('the composer queue corners', () => {
  const css = stylesheet('styles.css');

  it('rounds its top corners to the composer, inside the 1px border', () => {
    // cssRule squeezes the whitespace around parentheses.
    expect(cssRule(css, '.composer-queue')['border-radius']).toBe('calc(var(--radius-2xl)- 1px)calc(var(--radius-2xl)- 1px)0 0');
  });

  it('stays square under a header or controls row, ignoring the positioned grip and cat', () => {
    expect(cssRule(css, '.composer > :not(.absolute, .chat-mascot) ~ .collapse-wrap .composer-queue')['border-radius']).toBe('0');
  });

  it('is the class the queue renders with', () => {
    const pane = readFileSync(fileURLToPath(new URL('./ChatPane.tsx', import.meta.url)), 'utf8');
    expect(pane).toContain('className="composer-queue ');
  });
});
