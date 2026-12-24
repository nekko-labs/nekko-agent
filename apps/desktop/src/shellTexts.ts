import { fillText, isShipped, type Language, type ShippedLanguage, type TextVars } from './languages.js';

/*
 * The words outside the page: the tray, the macOS menu bar, notifications and
 * the goodbye card (#3464). They work like `renderer/texts.ts`, with a short
 * list of their own, so the main process never reads the page's.
 * `shellTexts.test.ts` fails when a language lacks one.
 */

type Texts = Record<string, string>;
const load: Record<Exclude<ShippedLanguage, 'en'>, () => Promise<{ default: Texts }>> = {
  es: () => import('./shellLocales/es.json'),
  fr: () => import('./shellLocales/fr.json'),
  de: () => import('./shellLocales/de.json'),
  pt: () => import('./shellLocales/pt.json'),
  ja: () => import('./shellLocales/ja.json'),
  zh: () => import('./shellLocales/zh.json'),
};

let wanted: Language = 'en';
let texts: Texts = {};

/** Changes the language; answers once its words are in use. `pack` has the words of a plugin's language (#5467). */
export async function setShellLanguage(lang: Language, pack: Texts = {}): Promise<void> {
  wanted = lang;
  const next = !isShipped(lang) ? pack : lang === 'en' ? {} : await load[lang]().then((m) => m.default, () => ({}));
  // A second change may have come in while this one was read.
  if (wanted === lang) texts = next;
}

export const tx = (english: string, vars?: TextVars): string => fillText(texts[english] ?? english, vars);

/** Marks a text kept in a constant; the place that shows it calls `tx` on it. */
export const msg = <T extends string>(english: T): T => english;

/** A pack's words as they arrive in main from the page: texts only, and no more than a pack may have. */
export function packWords(value: unknown): Texts {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).slice(0, 20_000).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length <= 4_000));
}

/** Shell-only IPC: the page tells main the language in use, and a pack's words with it. */
export const LANGUAGE_CHANNEL = 'chrome:language';
