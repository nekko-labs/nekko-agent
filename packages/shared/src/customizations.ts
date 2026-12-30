/*
 * A person's customizations as one document (#4335). The engine owns it
 * (`customizations:get`, `customizations:update`): which pieces show, the
 * theme, the rail, where things were moved, and which of those this device
 * keeps to itself. The theme and rail stay in settings, where the app reads
 * them; the document is how they sync and export together.
 *
 * Exported, it is a Style plugin (`plugins:exportStyle`): the pieces and the
 * theme, nothing that runs. A Style plugin's pieces apply under the person's
 * own choices while it is on.
 */
import { findThemePreset, type ThemePreset } from './themes.js';
import { SIMPLE_ITEMS, type SimpleVisibility } from './simple-mode.js';

export interface CustomizationsTheme {
  mode: 'light' | 'dark' | 'system' | null;
  preset: string | null;
  accent: string | null;
  accent2: string | null;
  fontSans: string | null;
  fontMono: string | null;
  textScale: number | null;
}

export interface Customizations {
  format: 1;
  /** Piece id to show, hide or auto; null until first saved in the engine. */
  pieces: Record<string, SimpleVisibility> | null;
  theme: CustomizationsTheme;
  nav: { order: string[] | null; views: { skills?: boolean; connectors?: boolean } | null };
  /** Surface id to a slot, or `{ slot, layout }`. */
  placements: Record<string, string | { slot: string; layout?: string }>;
  /** Fields this device keeps to itself instead of following sync. */
  deviceOnly: Array<'pieces' | 'theme' | 'nav' | 'placements' | 'fleetCanvas'>;
  fleetCanvas?: { background: 'dots' | 'grid' | 'plain'; spacing: 16 | 24 | 32 } | null;
  /**
   * The plugin layout (`<plugin id>:<layout id>`) the Agents page draws on
   * this computer (#4336), or null for Nekko's own. It never syncs or exports.
   */
  layout?: string | null;
  /**
   * How the message box is drawn on this computer (#4958): today's card, or a
   * panel docked at the bottom like a terminal panel. Never syncs or exports.
   * null: never chosen here, so the arrangement a plugin theme names (#4960)
   * may decide. The person's own choice always wins over it.
   */
  composerStyle?: ComposerStyle | null;
  /**
   * How Nekko's own Agents page shows open chats on this computer: the board
   * (default) or tabs across the top. Never syncs or exports. A plugin layout
   * replaces either. null: never chosen here, as for `composerStyle`.
   */
  agentsView?: AgentsView | null;
}

export type ComposerStyle = 'card' | 'panel';
export type AgentsView = 'board' | 'tabs';

export type CustomizationsPatch = Partial<{
  pieces: Record<string, SimpleVisibility>;
  theme: Partial<CustomizationsTheme>;
  nav: Partial<Customizations['nav']>;
  placements: Customizations['placements'];
  deviceOnly: Customizations['deviceOnly'];
  layout: string | null;
  composerStyle: ComposerStyle;
  agentsView: AgentsView;
  fleetCanvas: Customizations['fleetCanvas'];
}>;

/** A theme as a Style plugin carries it: colours only. */
export interface StyleTheme {
  mode: 'light' | 'dark';
  accent: string;
  accent2: string;
  swatch: string[];
  paper?: string;
  surface?: string;
  surface2?: string;
  ink?: string;
  inkSoft?: string;
  inkFaint?: string;
  line?: string;
}

export interface StyleExport {
  id: string;
  fileName: string;
  /** The `.nekko` package, base64. */
  data: string;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const TOKENS = ['paper', 'surface', 'surface2', 'ink', 'inkSoft', 'inkFaint', 'line'] as const;
export type StyleToken = (typeof TOKENS)[number];

/** A short `#rgb` or a full `#rrggbb` as `#rrggbb`, lowercase; anything else is undefined. */
function hex(v: string | undefined | null): string | undefined {
  const s = v?.trim();
  if (!s) return undefined;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  return HEX.test(s) ? s.toLowerCase() : undefined;
}

/**
 * The theme an export carries: the mode and accents the person sees, and the
 * surface colours when they are known (from the page, or a preset that has them).
 */
export function styleTheme(look: { mode: 'light' | 'dark'; accent: string; accent2: string; preset?: ThemePreset; tokens?: Partial<Record<StyleToken, string>> }): StyleTheme | null {
  const accent = hex(look.accent), accent2 = hex(look.accent2);
  if (!accent || !accent2) return null;
  const out: StyleTheme = { mode: look.mode, accent, accent2, swatch: [] };
  for (const k of TOKENS) {
    const v = hex(look.tokens?.[k]) ?? hex(look.preset?.[k]);
    if (v) out[k] = v;
  }
  const swatch = (look.preset?.swatch ?? []).map(hex).filter((x): x is string => !!x).slice(0, 4);
  out.swatch = swatch.length ? swatch : [accent, accent2];
  return out;
}

/**
 * The theme of a saved document without a page to read (the CLI): its preset
 * and accents, the preset's mode when the person follows the system.
 */
export function styleThemeOfDocument(theme: CustomizationsTheme): StyleTheme | null {
  const fallback = theme.mode === 'dark' ? 'dark' : 'light';
  const preset = findThemePreset(theme.preset ?? undefined) ?? findThemePreset(fallback);
  if (!preset) return null;
  const mode: 'light' | 'dark' = theme.mode === 'light' || theme.mode === 'dark' ? theme.mode : preset.mode === 'dark' ? 'dark' : 'light';
  return styleTheme({ mode, preset, accent: theme.accent ?? preset.accent, accent2: theme.accent2 ?? preset.accent2 });
}

const PIECES = new Map(SIMPLE_ITEMS.map((i) => [i.id, i]));

/**
 * What the Style plugins that are on say about pieces, as choices: on or off
 * per piece, a later plugin over an earlier one. On for a piece that waits for
 * its moment keeps waiting; on for one that is off by default shows it.
 */
export function piecesFromPlugins(items: Array<{ kind: string; detail: unknown }>): Record<string, SimpleVisibility> {
  const out: Record<string, SimpleVisibility> = {};
  for (const c of items) {
    if (c.kind !== 'pieces' || !c.detail || typeof c.detail !== 'object') continue;
    for (const [id, on] of Object.entries(c.detail as Record<string, unknown>)) {
      const item = PIECES.get(id);
      if (!item || typeof on !== 'boolean') continue;
      out[id] = on ? (item.default === 'auto' ? 'auto' : 'show') : 'hide';
    }
  }
  return out;
}
