#!/usr/bin/env node
/**
 * The app's English texts, for whoever writes a language pack (#5467).
 *
 *   node scripts/language-pack-texts.mjs              prints { "English": "" } for every text
 *   node scripts/language-pack-texts.mjs it.json      says what a pack lacks, and what the app no longer has
 *
 * The page's texts and the ones outside it (tray, menus, notifications) are
 * the keys of a shipped language, which a test keeps complete. The names of
 * pages and the setup have lists of their own, read by their English.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '../apps/desktop/src');
const read = (path) => readFileSync(join(src, path), 'utf8');
const literal = (quoted) => quoted.slice(1, -1).replace(/\\(.)/g, '$1');

export function appTexts() {
  const texts = new Set([...Object.keys(JSON.parse(read('renderer/locales/de.json'))), ...Object.keys(JSON.parse(read('shellLocales/de.json')))]);
  const names = /export const en = \{([\s\S]*?)\n\};/.exec(read('renderer/i18n.ts'))[1];
  for (const m of names.matchAll(/^\s+'[^']+':\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/gm)) texts.add(literal(m[1]));
  for (const m of read('renderer/onboardingMessages.ts').matchAll(/\btext\(\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g)) texts.add(literal(m[1]));
  return [...texts].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), 'en') || (a < b ? -1 : 1));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const texts = appTexts();
  if (!process.argv[2]) console.log(JSON.stringify(Object.fromEntries(texts.map((t) => [t, ''])), null, 2));
  else {
    const pack = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    const known = new Set(texts);
    const missing = texts.filter((t) => !pack[t]);
    const unused = Object.keys(pack).filter((t) => !known.has(t));
    console.log(`${texts.length - missing.length} of ${texts.length} texts are translated.`);
    if (missing.length) console.log(`\nIn English for now (${missing.length}):\n${missing.map((t) => `  ${t}`).join('\n')}`);
    if (unused.length) console.log(`\nNo longer in the app (${unused.length}):\n${unused.map((t) => `  ${t}`).join('\n')}`);
  }
}
