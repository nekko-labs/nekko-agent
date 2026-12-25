import type { PluginLanguagePack } from '@nekko-agent/shared';
import { setPacks, type LanguagePack } from '../languages.js';
import { forgetLanguage } from './i18n.js';
import { useStore } from './store.js';

/*
 * Languages from plugins (#5467): a Style plugin's file that maps the app's
 * English texts to another language. The engine reads and checks it
 * (`plugins:languages`); here it joins the languages the app ships. A text the
 * pack lacks shows in English, and what is not translatable on purpose
 * (approvals, the install sheet) never reads it.
 */

/** Buttons that confirm or refuse something. A pack from anyone but Nekko Labs leaves them in English. */
export const NEKKO_WORDS: ReadonlySet<string> = new Set([
  'Always', 'Approval needed', 'Cancel', 'Confirm', 'Continue', 'Delete', 'Delete permanently', 'Install', 'Remove', 'Remove permanently', 'Review & install', 'Turn off', 'Turn on',
]);

const KEY = 'nekko.languagePacks';
let raw = '';

function publish(packs: LanguagePack[], next: string) {
  raw = next;
  setPacks(packs);
  forgetLanguage();
  useStore.setState((s) => ({ packsVersion: s.packsVersion + 1, textsVersion: s.textsVersion + 1 }));
}

export const hasLanguagePacks = () => raw !== '';

/** Puts the plugins' languages to use, and keeps them for the first page of the next run. */
export function takeLanguagePacks(list: readonly PluginLanguagePack[]): void {
  const packs = list.map(({ plugin, name, id, label, texts }) => ({
    id, label, name, texts: plugin.startsWith('nekko.') ? texts : Object.fromEntries(Object.entries(texts).filter(([english]) => !NEKKO_WORDS.has(english))),
  }));
  const next = packs.length ? JSON.stringify(packs) : '';
  if (next === raw) return;
  publish(packs, next);
  try {
    if (next) localStorage.setItem(KEY, next); else localStorage.removeItem(KEY);
  } catch { /* Too large or no storage: the next run starts in English for a moment. */ }
}

/** The languages of the last run, before the engine has answered. */
export function restoreLanguagePacks(): void {
  try {
    const kept = localStorage.getItem(KEY);
    if (kept) publish(JSON.parse(kept) as LanguagePack[], kept);
  } catch { /* English until the engine answers. */ }
}
