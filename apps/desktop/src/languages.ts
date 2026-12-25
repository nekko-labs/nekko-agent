/** Languages we ship UI translations for. */
export const LANGUAGES = [
  { code: 'en', label: 'English', badge: 'EN' },
  { code: 'es', label: 'Español', badge: 'ES' },
  { code: 'fr', label: 'Français', badge: 'FR' },
  { code: 'de', label: 'Deutsch', badge: 'DE' },
  { code: 'pt', label: 'Português', badge: 'PT' },
  { code: 'ja', label: '日本語', badge: 'あ' },
  { code: 'zh', label: '简体中文', badge: '中' },
] as const;

/** A language Nekko ships. */
export type ShippedLanguage = typeof LANGUAGES[number]['code'];
/** Any language in use: a shipped one, or the code of one a plugin brings (#5467). */
export type Language = ShippedLanguage | (string & {});
const languageCodes: ReadonlySet<string> = new Set(LANGUAGES.map(({ code }) => code));
export const isShipped = (value: string): value is ShippedLanguage => languageCodes.has(value);

/** A language a plugin brings: its texts by the English they stand for. */
export interface LanguagePack { id: string; label: string; /** The plugin's name. */ name: string; texts: Readonly<Record<string, string>> }
let packs: ReadonlyMap<string, LanguagePack> = new Map();
/** Replaces the plugins' languages. One with a shipped language's code is left out. */
export function setPacks(list: readonly LanguagePack[]): void {
  packs = new Map(list.filter((p) => /^[a-z]{2,3}$/.test(p.id) && !isShipped(p.id)).map((p) => [p.id, p]));
}
export const packOf = (code: string): LanguagePack | undefined => packs.get(code);
/** Every language that can be chosen now, the shipped ones first. */
export const languageChoices = (): { code: string; label: string; badge: string }[] =>
  [...LANGUAGES, ...[...packs.values()].map((p) => ({ code: p.id, label: p.label, badge: p.id.toUpperCase() }))];

export function supportedLanguage(tag?: unknown): Language | undefined {
  // Settings come from a file: anything but text is no choice.
  const base = typeof tag === 'string' ? tag.trim().toLowerCase().split(/[-_]/)[0] : undefined;
  return base && (isShipped(base) || packs.has(base)) ? base : undefined;
}

/** An explicit choice wins, then the first supported computer language, then English. */
export function pickLanguage(setting: unknown, preferences: readonly string[]): Language {
  const explicit = supportedLanguage(setting);
  if (explicit) return explicit;
  for (const preference of preferences) {
    const system = supportedLanguage(preference);
    if (system) return system;
  }
  return 'en';
}

export type TextVars = Record<string, string | number>;

/** Fills `{name}` blanks; one with no value stays as written. */
export const fillText = (text: string, vars?: TextVars): string =>
  vars ? text.replace(/\{(\w+)\}/g, (blank, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : blank)) : text;
