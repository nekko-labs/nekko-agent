import { THEME_ARRANGEMENTS, THEME_SHAPE_CHOICES, type ThemePreset } from '@nekko-agent/shared';

/*
 * The last theme the app applied, kept in localStorage so the next launch can
 * paint it before settings and the plugin list arrive (#5015). Plugin themes
 * arrive late; without this the first frame is the default violet. Only the
 * bounded look is kept: no fonts, no images. The real apply in the store
 * corrects it once the engine answers.
 */

export const THEME_SNAPSHOT_KEY = 'nekko.themeSnapshot';
const VERSION = 1;

/** The colour tokens a plugin theme sets, and the CSS variable each drives. */
export const PLUGIN_THEME_TOKENS = [
  ['paper', '--paper'], ['surface', '--surface'], ['surface2', '--surface-2'], ['ink', '--ink'],
  ['inkSoft', '--ink-soft'], ['inkFaint', '--ink-faint'], ['line', '--line'],
] as const satisfies ReadonlyArray<readonly [keyof ThemePreset, string]>;

export type ThemeLook = {
  mode: 'light' | 'dark';
  presetId?: string;
  accent: string;
  accent2: string;
  /** Plugin colour tokens by preset key (`paper`, `ink`, ...), only for a plugin theme. */
  tokens: Record<string, string>;
  /** Shape choices by key (`font`, `corners`, `density`, `panes`), only for a plugin theme. */
  shape: Record<string, string>;
  /** The arrangement the plugin theme names, if any. */
  arrangement?: string;
};

export interface ThemeSnapshotStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const hex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const TOKEN_KEYS: readonly string[] = PLUGIN_THEME_TOKENS.map(([key]) => key);
const SHAPE_CHOICES: Record<string, readonly string[]> = THEME_SHAPE_CHOICES;

/** The look a resolved theme paints, in the form the snapshot keeps. */
export function lookOf(resolved: { mode: string; presetId?: string; preset?: ThemePreset; accent: string; accent2: string }): ThemeLook {
  const plugin = resolved.preset?.plugin ? resolved.preset : undefined;
  const tokens: Record<string, string> = {};
  const shape: Record<string, string> = {};
  if (plugin) {
    for (const [key] of PLUGIN_THEME_TOKENS) {
      const v = plugin[key];
      if (typeof v === 'string' && v) tokens[key] = v;
    }
    for (const key of Object.keys(THEME_SHAPE_CHOICES)) {
      const v = plugin[key as keyof ThemePreset];
      if (typeof v === 'string' && v) shape[key] = v;
    }
  }
  return {
    mode: resolved.mode === 'dark' ? 'dark' : 'light',
    presetId: resolved.presetId,
    accent: resolved.accent,
    accent2: resolved.accent2,
    tokens,
    shape,
    arrangement: plugin?.arrangement,
  };
}

/** The saved look, or undefined when nothing is saved, it is unreadable, or it is from another version. */
export function readThemeSnapshot(storage: ThemeSnapshotStorage | undefined): ThemeLook | undefined {
  let raw: string | null;
  try { raw = storage?.getItem(THEME_SNAPSHOT_KEY) ?? null; } catch { return undefined; }
  if (!raw) return undefined;
  let v: Record<string, unknown>;
  try { v = JSON.parse(raw) as Record<string, unknown>; } catch { return undefined; }
  if (!v || typeof v !== 'object' || v.v !== VERSION) return undefined;
  if ((v.mode !== 'light' && v.mode !== 'dark') || !hex(v.accent) || !hex(v.accent2)) return undefined;
  if (v.presetId !== undefined && typeof v.presetId !== 'string') return undefined;
  const tokens: Record<string, string> = {};
  const savedTokens = (v.tokens ?? {}) as Record<string, unknown>;
  for (const key of TOKEN_KEYS) if (hex(savedTokens[key])) tokens[key] = savedTokens[key];
  const shape: Record<string, string> = {};
  const savedShape = (v.shape ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(SHAPE_CHOICES)) {
    const value = savedShape[key];
    if (typeof value === 'string' && SHAPE_CHOICES[key].includes(value)) shape[key] = value;
  }
  const arrangement = typeof v.arrangement === 'string' && Object.hasOwn(THEME_ARRANGEMENTS, v.arrangement) ? v.arrangement : undefined;
  return { mode: v.mode, presetId: v.presetId as string | undefined, accent: v.accent, accent2: v.accent2, tokens, shape, arrangement };
}

/** Saves the look. Writes only when the stored value would change. Returns whether it wrote. */
export function writeThemeSnapshot(look: ThemeLook, storage: ThemeSnapshotStorage | undefined): boolean {
  if (!storage) return false;
  const json = JSON.stringify({ v: VERSION, ...look });
  try {
    if (storage.getItem(THEME_SNAPSHOT_KEY) === json) return false;
    storage.setItem(THEME_SNAPSHOT_KEY, json);
    return true;
  } catch {
    // Private mode or a full quota: the next launch paints the default, as before.
    return false;
  }
}

/** Forgets the saved look, so a removed plugin's colours are not painted again. */
export function clearThemeSnapshot(storage: ThemeSnapshotStorage | undefined): void {
  try { storage?.removeItem(THEME_SNAPSHOT_KEY); } catch { /* nothing saved to clear */ }
}

/** The browser's localStorage, or undefined where there is none (tests, sandboxed frames). */
export function themeSnapshotStorage(): ThemeSnapshotStorage | undefined {
  try { return globalThis.localStorage ?? undefined; } catch { return undefined; }
}
