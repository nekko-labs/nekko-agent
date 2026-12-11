import { describe, expect, it } from 'vitest';
import { cssRule, stylesheet } from '../../tests/css.js';

const TEXT = '.msg-ai[data-streaming] [data-chat-search-text]';

describe('the streaming wave CSS', () => {
  const css = stylesheet('styles.css');
  it('is a slow, wide accent band in the text fill, clipped to the glyphs', () => {
    const text = cssRule(css, TEXT);
    expect(text.animation).toMatch(/^stream-wave 4\.5s /);
    expect(text['background-image']).toContain('var(--accent)');
    expect(text['background-image']).toContain('calc(50% - 6em)');
    expect(text['background-clip']).toBe('text');
    expect(text['-webkit-background-clip']).toBe('text');
  });

  it('colours only the letters: no overlay, prose shows the fill, code and cards keep their ink', () => {
    const sheet = css.toString();
    expect(sheet).not.toContain('.stream-wave-band');
    expect(sheet).not.toMatch(/stream-wave[^{]*\{[^}]*mix-blend-mode/);
    expect(cssRule(css, `${TEXT} :is(p, li)`).color).toBe('transparent');
    expect(cssRule(css, `${TEXT} :is(p, li) :is(code, [data-code-block], .md-link-card)`).color).toBe('var(--ink)');
  });

  it('fades new words from paper to full ink, opaque so it reads the same over the fill', () => {
    const steps = [0, 1, 2, 3].map((i) => cssRule(css, `::highlight(stream-fade-${i})`).color);
    expect(steps).toEqual([12, 38, 64, 86].map((p) => `color-mix(in srgb,var(--ink)${p}%,var(--paper))`));
  });
});
