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

export type Language = typeof LANGUAGES[number]['code'];
const languageCodes: ReadonlySet<string> = new Set(LANGUAGES.map(({ code }) => code));
export const isLanguage = (value: string): value is Language => languageCodes.has(value);

export function supportedLanguage(tag?: unknown): Language | undefined {
  // Settings come from a file: anything but text is no choice.
  const base = typeof tag === 'string' ? tag.trim().toLowerCase().split(/[-_]/)[0] : undefined;
  return base && isLanguage(base) ? base : undefined;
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
