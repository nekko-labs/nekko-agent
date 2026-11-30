import { describe, expect, it } from 'vitest';
import { createPromptReuseTracker } from './promptReuse.js';

const body = 'Review the latest changes and summarize any problems you find';

describe('prompt reuse tracker', () => {
  it('offers on the third similar send only, with case, spacing, punctuation and small typos', () => {
    const track = createPromptReuseTracker();
    expect(track(body, [])).toBe(false);
    expect(track(` ${body.toUpperCase().replace(' AND ', '\n  AND ')}! `, [])).toBe(false);
    expect(track(body.replace('changes', 'changs'), [])).toBe(true);
    expect(track(body, [])).toBe(false);
  });

  it('does not combine distinct tasks or parameter changes', () => {
    const track = createPromptReuseTracker();
    for (const text of [body, body.replace('latest', 'oldest'), body.replace('latest', 'first'), body]) expect(track(text, [])).toBe(false);
    expect(track(body, [])).toBe(true);
  });

  it('ignores saved prompts, commands, and whitespace', () => {
    const track = createPromptReuseTracker();
    for (let i = 0; i < 4; i++) {
      expect(track(body, [`${body}.`])).toBe(false);
      expect(track('/plan', [])).toBe(false);
      expect(track('  \n ', [])).toBe(false);
    }
    expect(track(body, [])).toBe(false);
  });
});
