import { readFileSync } from 'fs';
import { join } from 'path';
import vm from 'vm';
import { describe, expect, it } from 'vitest';
import { THEME_SHAPE_CHOICES, type ThemePreset } from '@nekko-agent/shared';
import { lookOf, PLUGIN_THEME_TOKENS, readThemeSnapshot, THEME_SNAPSHOT_KEY, type ThemeLook } from './themeSnapshot.js';

const source = readFileSync(join(__dirname, 'public/themeBoot.js'), 'utf8');

/** Runs the boot script against a fake page whose localStorage holds `stored`. */
function boot(stored: string | null, throwing = false) {
  const attrs = new Map<string, string>();
  const props = new Map<string, string>();
  const document = { documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v), style: { setProperty: (k: string, v: string) => props.set(k, v) } } };
  const localStorage = { getItem: (k: string) => { if (throwing) throw new Error('denied'); return k === THEME_SNAPSHOT_KEY ? stored : null; } };
  vm.runInNewContext(source, { document, localStorage });
  return { attrs, props };
}

/** What the app's own apply (store.applyTheme) puts on the page for a look. */
function expected(look: ThemeLook) {
  const attrs = new Map<string, string>([['data-theme', look.mode]]);
  const props = new Map<string, string>();
  if (look.presetId) attrs.set('data-preset', look.presetId);
  for (const [key, cssVar] of PLUGIN_THEME_TOKENS) if (look.tokens[key]) props.set(cssVar, look.tokens[key]);
  for (const key of Object.keys(THEME_SHAPE_CHOICES)) if (look.shape[key]) attrs.set(`data-theme-${key}`, look.shape[key]);
  props.set('--accent', look.accent);
  props.set('--accent-2', look.accent2);
  return { attrs, props };
}

const ideDark: ThemePreset = {
  id: 'nekko.ide:dark', label: 'IDE Dark', mode: 'dark',
  accent: '#4d9df8', accent2: '#c792ea', swatch: ['#4d9df8', '#c792ea', '#1e1f22'],
  paper: '#1e1f22', surface: '#26282c', surface2: '#2e3035', line: '#393b40',
  ink: '#dfe1e5', inkSoft: '#a9adb5', inkFaint: '#868a92',
  font: 'geist-mono', corners: 'square', density: 'compact', panes: 'flat', arrangement: 'editor',
  plugin: { id: 'nekko.ide', name: 'IDE' },
};
const ide = lookOf({ mode: 'dark', presetId: 'nekko.ide:dark', preset: ideDark, accent: '#4d9df8', accent2: '#c792ea' });
const nebula = lookOf({ mode: 'light', presetId: 'nebula', accent: '#6652a3', accent2: '#a13d76' });
const json = (look: ThemeLook) => JSON.stringify({ v: 1, ...look });
const reads = (raw: string) => readThemeSnapshot({ getItem: () => raw, setItem() {}, removeItem() {} });
const nothing = { attrs: new Map(), props: new Map() };

describe('theme boot script', () => {
  it('sets what the app sets for a built-in theme', () => {
    expect(boot(json(nebula))).toEqual(expected(nebula));
  });

  it('sets what the app sets for a plugin theme', () => {
    expect(boot(json(ide))).toEqual(expected(ide));
  });

  it('accepts every shape choice themeSnapshot.ts accepts', () => {
    for (const [key, values] of Object.entries(THEME_SHAPE_CHOICES)) {
      for (const value of values) {
        const look: ThemeLook = { ...ide, shape: { [key]: value } };
        expect(reads(json(look))).toBeDefined();
        expect(boot(json(look))).toEqual(expected(look));
      }
    }
  });

  it('does nothing when nothing is saved', () => {
    expect(boot(null)).toEqual(nothing);
  });

  it('does nothing for the data themeSnapshot.ts rejects', () => {
    const bad = [
      '{not json', '', 'null', '"x"', '[]',
      JSON.stringify({ v: 2, ...nebula }),
      JSON.stringify({ ...nebula }),
      JSON.stringify({ v: 1, ...nebula, mode: 'sepia' }),
      JSON.stringify({ v: 1, ...nebula, accent: 'red' }),
      JSON.stringify({ v: 1, ...nebula, accent2: undefined }),
      JSON.stringify({ v: 1, ...nebula, presetId: 4 }),
    ];
    for (const raw of bad) {
      expect(reads(raw)).toBeUndefined();
      expect(boot(raw)).toEqual(nothing);
    }
  });

  it('ignores a colour that is not hex and a shape value that is not a name', () => {
    const raw = JSON.stringify({ v: 1, ...ide, tokens: { paper: 'url(x)', ink: '#ffffff' }, shape: { corners: 'round;}', font: 'geist' } });
    const { attrs, props } = boot(raw);
    expect(props.has('--paper')).toBe(false);
    expect(props.get('--ink')).toBe('#ffffff');
    expect(attrs.has('data-theme-corners')).toBe(false);
    expect(attrs.get('data-theme-font')).toBe('geist');
  });

  it('does nothing when storage throws', () => {
    expect(boot(null, true)).toEqual(nothing);
  });

  it('is the file index.html loads, as a classic script, with the CSP unchanged', () => {
    const html = readFileSync(join(__dirname, 'index.html'), 'utf8');
    expect(html).toMatch(/<script src="\.\/themeBoot\.js"><\/script>/);
    expect(html).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(source.length).toBeLessThan(2048);
  });
});
