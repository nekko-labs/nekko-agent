// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { languageChoices, LANGUAGES, setPacks, supportedLanguage } from '../languages.js';
import { packWords, setShellLanguage, tx as shellTx } from '../shellTexts.js';
import { resolveLang, translate } from './i18n.js';
import { hasLanguagePacks, restoreLanguagePacks, takeLanguagePacks } from './languagePacks.js';
import { onboardingText } from './onboardingMessages.js';
import { useStore } from './store.js';
import { tx } from './texts.js';

const italian = (plugin: string) => ({ plugin, name: 'Italiano', id: 'it', label: 'Italiano', texts: { Installed: 'Installati', Cancel: 'Annulla', 'Added {n} days ago': 'Aggiunto {n} giorni fa', Settings: 'Impostazioni', Back: 'Indietro' } });
const speak = (language: string) => useStore.setState((s) => ({ settings: { ...s.settings, language } as never }));

beforeEach(() => { localStorage.clear(); });
afterEach(() => { takeLanguagePacks([]); speak('en'); });

describe('languages from plugins (#5467)', () => {
  it('joins the languages while its plugin is on, and the choice waits for it when it is off', () => {
    speak('it');
    expect(resolveLang('it', ['de'])).toBe('de');
    expect(tx('Installed')).toBe('Installed');
    takeLanguagePacks([italian('nekko.italiano')]);
    expect(languageChoices().at(-1)).toEqual({ code: 'it', label: 'Italiano', badge: 'IT' });
    expect(tx('Installed')).toBe('Installati');
    expect(tx('Added {n} days ago', { n: 3 })).toBe('Aggiunto 3 giorni fa');
    expect(tx('No such text')).toBe('No such text');
    // The page names and the setup keep lists of their own; the pack covers them by their English.
    expect(translate('it', 'nav.settings')).toBe('Impostazioni');
    expect(translate('it', 'nav.models')).toBe('Models');
    expect(onboardingText('it', 'back')).toBe('Indietro');
    takeLanguagePacks([]);
    expect(languageChoices()).toHaveLength(LANGUAGES.length);
    expect(tx('Installed')).toBe('Installed');
  });

  it('is used at once on the next run', () => {
    takeLanguagePacks([italian('nekko.italiano')]);
    setPacks([]);
    restoreLanguagePacks();
    expect(supportedLanguage('it-IT')).toBe('it');
    expect(hasLanguagePacks()).toBe(true);
  });

  it('leaves the buttons that confirm or refuse in English, unless Nekko Labs made it', () => {
    speak('it');
    takeLanguagePacks([italian('com.example.italian')]);
    expect(tx('Installed')).toBe('Installati');
    expect(tx('Cancel')).toBe('Cancel');
    takeLanguagePacks([italian('nekko.italiano')]);
    expect(tx('Cancel')).toBe('Annulla');
  });

  it('never replaces a language Nekko ships', () => {
    setPacks([{ id: 'de', label: 'Other German', name: 'x', texts: {} }, { id: '../x', label: 'x', name: 'x', texts: {} }]);
    expect(languageChoices()).toHaveLength(LANGUAGES.length);
    const schema = readFileSync(join(import.meta.dirname, '../../../../packages/shared/schemas/nekko-package-2.json'), 'utf8');
    const refused = /"enum":\s*(\[[^\]]*"zh"[^\]]*\])/.exec(schema)![1]!;
    expect((JSON.parse(refused) as string[]).sort()).toEqual(LANGUAGES.map((l) => l.code).sort());
  });

  it('reaches the tray and notifications as words only', async () => {
    await setShellLanguage('it', packWords({ 'Reply finished': 'Risposta finita', bad: 3 }));
    expect(shellTx('Reply finished')).toBe('Risposta finita');
    expect(shellTx('Reply failed')).toBe('Reply failed');
    expect(packWords('x')).toEqual({});
    await setShellLanguage('en');
  });
});
