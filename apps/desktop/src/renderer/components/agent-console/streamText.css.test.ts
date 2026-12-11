import { describe, expect, it } from 'vitest';
import { cssRule, stylesheet } from '../../tests/css.js';

describe('the streaming wave CSS', () => {
  const css = stylesheet('styles.css');
  it('is a slow, wide, accent band moved by transform', () => {
    const band = cssRule(css, '.stream-wave-band');
    expect(band.animation).toMatch(/^stream-wave 4\.5s /);
    expect(band.width).toBe('12em');
    expect(band.background).toContain('var(--accent)');
    expect(band['will-change']).toBe('transform');
  });

  it('tints only what it passes: screen on light themes, multiply on dark', () => {
    expect(cssRule(css, '.stream-wave')['mix-blend-mode']).toBe('screen');
    expect(cssRule(css, ".stream-wave")['pointer-events']).toBe('none');
    expect(cssRule(css, "[data-theme='dark'] .stream-wave")['mix-blend-mode']).toBe('multiply');
  });

  it('fades new words from faint to full ink', () => {
    const steps = [0, 1, 2, 3].map((i) => cssRule(css, `::highlight(stream-fade-${i})`).color);
    expect(steps).toEqual([12, 38, 64, 86].map((p) => `color-mix(in srgb,var(--ink)${p}%,transparent)`));
  });
});
