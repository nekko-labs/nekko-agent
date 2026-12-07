import { describe, expect, it } from 'vitest';
import { CUT_MARKER, MAX_PICKED_TEXT, MAX_PICKED_TOTAL, capText, limitPickedTexts, utf8Length } from './picked-limits.js';

const big = (n: number) => 'x'.repeat(n);

describe('limits on picked skills and saved prompts (mirrors the daemon)', () => {
  it('cuts one long text with a marker and leaves short ones', () => {
    const { skills, prompts, limited } = limitPickedTexts([big(MAX_PICKED_TEXT + 100), 'Make a plan.'], ['Be brief.']);
    expect(skills[0].endsWith(CUT_MARKER)).toBe(true);
    expect(utf8Length(skills[0])).toBeLessThanOrEqual(MAX_PICKED_TEXT + utf8Length(CUT_MARKER));
    expect(skills[1]).toBe('Make a plan.');
    expect(prompts).toEqual(['Be brief.']);
    expect(limited).toBe(1);
  });

  it('stops at the total: four full texts fill it and the rest are left out', () => {
    const { skills, prompts, limited } = limitPickedTexts(Array.from({ length: 5 }, () => big(MAX_PICKED_TEXT)), ['Be brief.']);
    expect(skills.length).toBe(4);
    expect(prompts).toEqual([]);
    expect(limited).toBe(2);
    expect(skills.reduce((n, t) => n + utf8Length(t), 0)).toBeLessThanOrEqual(MAX_PICKED_TOTAL);
  });

  it('counts bytes and never splits a character', () => {
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('🐱')).toBe(4);
    expect(capText('é'.repeat(20), 5)).toBe('éé' + CUT_MARKER);
    expect(capText('short', 10)).toBe('short');
  });
});
