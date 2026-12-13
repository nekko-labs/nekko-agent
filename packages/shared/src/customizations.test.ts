import { describe, expect, it } from 'vitest';
import { piecesFromPlugins, styleTheme, styleThemeOfDocument } from './customizations.js';
import { findThemePreset } from './themes.js';

describe('customizations', () => {
  it("turns a plugin's on and off into choices, a later plugin over an earlier one", () => {
    const got = piecesFromPlugins([
      { kind: 'theme', detail: { model: false } },
      { kind: 'pieces', detail: { model: false, cost: true, hardware: true, nope: true, effort: 'yes' } },
      { kind: 'pieces', detail: { cost: false } },
    ]);
    expect(got).toEqual({ model: 'hide', cost: 'hide', hardware: 'auto' });
  });

  it('keeps only colours an export can carry', () => {
    const t = styleTheme({ mode: 'dark', accent: '#ABC', accent2: '#00c2a8', tokens: { paper: '#0b0c14', ink: 'rgb(1,2,3)' } })!;
    expect(t).toEqual({ mode: 'dark', accent: '#aabbcc', accent2: '#00c2a8', swatch: ['#aabbcc', '#00c2a8'], paper: '#0b0c14' });
    expect(styleTheme({ mode: 'light', accent: 'red', accent2: '#000000' })).toBeNull();
  });

  it("resolves a saved document's theme without a page", () => {
    const dark = findThemePreset('dark')!;
    const t = styleThemeOfDocument({ mode: 'system', preset: 'dark', accent: null, accent2: '#112233', fontSans: null, fontMono: null, textScale: null })!;
    expect(t.mode).toBe('dark');
    expect(t.accent).toBe(dark.accent.toLowerCase());
    expect(t.accent2).toBe('#112233');
  });
});
