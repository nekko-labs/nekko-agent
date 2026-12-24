import { resolveLang, useLanguage, type Language } from './i18n.js';
import { useStore } from './store.js';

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
 * What people or plugins write is never passed here.
 */

type Texts = Record<string, string>;
type Vars = Record<string, string | number>;

const load: Record<Exclude<Language, 'en'>, () => Promise<{ default: Texts }>> = {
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
  if (lang === 'en' || loaded.has(lang)) return;
  try {
    loaded.set(lang, (await load[lang]()).default);
    useStore.setState({ textsVersion: loaded.size });
  } catch { /* English stays. */ }
}

/** One text in `lang`. */
export function textIn(lang: Language, english: string, vars?: Vars): string {
  const text = loaded.get(lang)?.[english] ?? english.replace(/\|[^|]*$/, '');
  return vars ? text.replace(/\{(\w+)\}/g, (blank, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : blank)) : text;
}

/** One text in the language in use now. The page that shows it calls `useTexts`, so it follows a change. */
export const tx = (english: string, vars?: Vars): string => textIn(resolveLang(useStore.getState?.()?.settings?.language), english, vars);

/** Marks a text kept in a constant, where it is not shown yet: the place that shows it calls `tx` on it. */
export const msg = <T extends string>(english: T): T => english;

/** Draws the page again when the language changes or its texts arrive. */
export function useTexts(): void {
  const lang = useLanguage();
  useStore((s) => s.textsVersion);
  if (lang !== 'en' && !loaded.has(lang)) void loadTexts(lang);
}
