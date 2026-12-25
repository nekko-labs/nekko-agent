import { currentLang, useLanguage, type Language } from './i18n.js';
import { useStore } from './store.js';
import { fillText, isShipped, packOf, type ShippedLanguage, type TextVars } from '../languages.js';

/*
 * The app's words in the person's language (#3464).
 *
 * A text is written where it is used, in English: `tx('Nothing new.')`. The
 * English is the key: `locales/<language>.json` maps it to the translation, and
 * one that is missing shows in English. `texts.test.ts` reads every `tx` and
 * `msg` in the source and fails when a language lacks one, so a new text comes
 * with its translations.
 *
 * Blanks are named: `tx('Added {n} days ago', { n })`. Two English texts that
 * are the same but mean different things take a note after a bar: `tx('Open|state')`.
 * A plugin can bring another language (#5467, `languagePacks.ts`): the same map.
 * What people or plugins write is never passed here.
 *
 * `store.ts` uses this file and this file uses the store, so `tx` and `msg` are
 * functions, which exist before either file has run. Don't call `tx` while a
 * file is loading: there is no store, and no language, yet.
 */

type Texts = Record<string, string>;

const load: Record<Exclude<ShippedLanguage, 'en'>, () => Promise<{ default: Texts }>> = {
  es: () => import('./locales/es.json'),
  fr: () => import('./locales/fr.json'),
  de: () => import('./locales/de.json'),
  pt: () => import('./locales/pt.json'),
  ja: () => import('./locales/ja.json'),
  zh: () => import('./locales/zh.json'),
};

const loaded = new Map<Language, Texts>();

/** Reads a language's texts once. Only the language in use is ever read. */
export async function loadTexts(lang: Language): Promise<void> {
  if (!isShipped(lang) || lang === 'en' || loaded.has(lang)) return;
  try {
    loaded.set(lang, (await load[lang]()).default);
    useStore.setState({ textsVersion: loaded.size });
  } catch { /* English stays. */ }
}

/** One text in `lang`. */
export function textIn(lang: Language, english: string, vars?: TextVars): string {
  return fillText((loaded.get(lang) ?? packOf(lang)?.texts)?.[english] ?? english.replace(/\|[^|]*$/, ''), vars);
}

/** One text in the language in use now. The page that shows it calls `useTexts`, so it follows a change. */
export function tx(english: string, vars?: TextVars): string {
  return textIn(currentLang(useStore.getState?.()?.settings?.language), english, vars);
}

/** A label inside a sentence: small letters, except in German, where nouns keep theirs. */
export function lowerLabel(label: string): string {
  return currentLang(useStore.getState?.()?.settings?.language) === 'de' ? label : label.toLowerCase();
}

/** Marks a text kept in a constant, where it is not shown yet: the place that shows it calls `tx` on it. */
export function msg<T extends string>(english: T): T {
  return english;
}

/** Draws the page again when the language changes or its texts arrive. */
export function useTexts(): void {
  const lang = useLanguage();
  useStore((s) => s.textsVersion);
  if (lang !== 'en' && !loaded.has(lang)) void loadTexts(lang);
}
