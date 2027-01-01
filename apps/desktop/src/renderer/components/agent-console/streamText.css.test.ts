import { describe, expect, it } from 'vitest';
import { cssRule, stylesheet } from '../../tests/css.js';

describe('the streaming reply CSS', () => {
  const css = stylesheet('styles.css');
  it('has no accent wave: no text-clipped fill or moving band on the reply (#4747)', () => {
    const sheet = css.toString();
    expect(sheet).not.toContain('stream-wave');
    expect(sheet).not.toContain('data-streaming');
    expect(sheet).not.toContain('.stream-wave-band');
  });

  it('fades new words from paper to full ink, opaque so it reads the same over prose and code', () => {
    const steps = [0, 1, 2, 3].map((i) => cssRule(css, `.word-fade::highlight(stream-fade-${i})`).color);
    expect(steps).toEqual([12, 38, 64, 86].map((p) => `color-mix(in srgb,var(--ink)${p}%,var(--paper))`));
  });

  it('has no bare ::highlight() rule: one is matched and styled for every element of the app (#1998)', () => {
    const bare: string[] = [];
    css.walkRules(/::highlight\(/, (rule) => { bare.push(...rule.selectors.filter((s) => s.trim().startsWith('::highlight('))); });
    expect(bare).toEqual([]);
  });
});
