import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { settings: { language: 'en' } };
vi.mock('./store.js', () => ({ useStore: { getState: () => state, setState: () => {} } }));

import { LANGUAGES } from './i18n.js';
import { SHARED_TEXTS } from './sharedTexts.js';
import { loadTexts, tx } from './texts.js';

const here = import.meta.dirname;
const others = LANGUAGES.map((l) => l.code).filter((c) => c !== 'en');
const textsOf = (lang: string) => JSON.parse(readFileSync(join(here, 'locales', `${lang}.json`), 'utf8')) as Record<string, string>;

/** Every text the source passes to `tx` or marks with `msg`, and the shared ones. */
function used(): Set<string> {
  const found = new Set<string>(SHARED_TEXTS);
  for (const file of readdirSync(here, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || /\.test\./.test(file) || file === 'texts.ts') continue;
    const source = readFileSync(join(here, file), 'utf8');
    for (const m of source.matchAll(/\b(?:tx|msg)\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")/g)) found.add((m[1] ?? m[2]).replace(/\\(['"\\])/g, '$1'));
  }
  return found;
}
const blanks = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

describe('the app\'s words in other languages (#3464)', () => {
  const texts = used();

  it.each(others)('%s has every text, with the same blanks, and no others', (lang) => {
    const translated = textsOf(lang);
    expect([...texts].filter((t) => !translated[t]?.trim()), 'missing').toEqual([]);
    expect(Object.keys(translated).filter((t) => !texts.has(t)), 'not used any more').toEqual([]);
    expect(Object.entries(translated).filter(([en, t]) => blanks(en).join() !== blanks(t).join()).map(([en]) => en), 'different blanks').toEqual([]);
  });

  describe('tx', () => {
    beforeEach(() => { state.settings.language = 'en'; });

    it('shows English until the language is read, then the translation, and English for one it lacks', async () => {
      expect(tx('Installed')).toBe('Installed');
      state.settings.language = 'es';
      expect(tx('Installed')).toBe('Installed');
      await loadTexts('es');
      expect(tx('Installed')).toBe(textsOf('es').Installed);
      expect(tx('No such text here')).toBe('No such text here');
    });

    it('fills the blanks, leaves unknown ones, and drops the note after a bar', () => {
      expect(tx('Added {n} days ago', { n: 3 })).toBe('Added 3 days ago');
      expect(tx('{a} and {b}', { a: '$&' })).toBe('$& and {b}');
      expect(tx('Open|state')).toBe('Open');
    });
  });
});
