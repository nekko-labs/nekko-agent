import bundled from '../../../../docs/hub/whats-new.json';
import { contrastRatio, parseColor } from './contrast.js';
import { lineOf, newerLine } from './whatsNew.js';

/**
 * When Nekko asks someone to update, and what it shows them. Pure helpers, kept
 * out of the components so they test without a DOM (spec/desktop/update-prompts.md).
 */

declare const __BUILD_DATE__: string | undefined;

/** The day this build was made; null where the build does not say (tests). */
export const BUILD_DATE: string | null = typeof __BUILD_DATE__ === 'string' ? __BUILD_DATE__ : null;

const DAY = 86_400_000;

/** How far behind the newest release the full-page prompt starts. */
export const BEHIND_DAYS = 14;
/** Release lines behind that count as a very old version. */
export const OLD_LINES = 2;
/** The least time between two big prompts. */
export const PROMPT_EVERY_DAYS = 7;
/** With update checks off, the build's age that puts "Check" in the title bar. */
export const AGE_DAYS = 28;
/** The big prompts belong to the app's start: an offer that arrives later than this waits for the next one. */
export const LAUNCH_WINDOW_MS = 20_000;

/** One line of a scene's window: a name, what it is, and a button that gets pressed. */
export interface SceneRow { title: string; detail?: string; action: string; done: string }
/** A highlight acted out in a small window, from `scene` in whats-new.json. */
export interface Scene { headline: string; name: string; rows: SceneRow[] }
export interface Missed { title: string; detail: string; pr: number; major: boolean; scene?: Scene }
export interface MissedLine { line: string; items: Missed[] }

/** The most highlights the "What's new" panel shows for a line, and scenes the prompt plays. */
const PER_LINE = 5;
const SCENES = 3;

const words = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() && v.length <= max ? v : null);
const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function readScene(raw: unknown): Scene | undefined {
  const scene = record(raw);
  const headline = words(scene?.headline, 32);
  const name = words(scene?.name, 32);
  if (!scene || !headline || !name || !Array.isArray(scene.rows)) return undefined;

  const rows = scene.rows.slice(0, 3).flatMap((r): SceneRow[] => {
    const row = record(r);
    const title = words(row?.title, 48);
    const action = words(row?.action, 14);
    const done = words(row?.done, 14);
    const detail = words(row?.detail, 60);

    return title && action && done ? [{ title, action, done, ...(detail ? { detail } : {}) }] : [];
  });

  return rows.length ? { headline, name, rows } : undefined;
}

/** The highlights file comes from the network: keep what is well formed, drop the rest. */
function readLine(entry: unknown): Missed[] {
  const list = record(entry)?.highlights;
  if (!Array.isArray(list)) return [];

  return list.flatMap((raw): Missed[] => {
    const h = record(raw);
    const title = words(h?.title, 120);
    const detail = words(h?.detail, 160);
    if (!h || !title || !detail || typeof h.pr !== 'number' || !Number.isInteger(h.pr) || h.pr < 1) return [];
    const scene = readScene(h.scene);

    return [{ title, detail, pr: h.pr, major: h.major === true, ...(scene ? { scene } : {}) }];
  });
}

const isLine = (key: string) => /^\d+\.\d+$/.test(key);

/** The headliners when a line has some, else its first highlights. */
function headliners(items: Missed[]): Missed[] {
  const major = items.filter((h) => h.major);

  return (major.length ? major : items).slice(0, PER_LINE);
}

function lines(data: unknown, keep: (line: string) => boolean, seen: ReadonlySet<number>): MissedLine[] {
  return Object.entries(record(data) ?? {})
    .filter(([line]) => isLine(line) && keep(line))
    .map(([line, entry]) => ({ line, items: headliners(readLine(entry).filter((h) => !seen.has(h.pr))) }))
    .filter((l) => l.items.length > 0)
    .sort((a, b) => (newerLine(a.line, b.line) === a.line ? -1 : 1));
}

/** What an update would bring, newest line first: the offer's highlights less the ones this build already has. */
export function missedLines(highlights: unknown, running: string, own: unknown = bundled): MissedLine[] {
  const line = lineOf(running);
  if (!line) return [];
  const seen = new Set(readLine(record(own)?.[line]).map((h) => h.pr));

  return lines(highlights, (l) => newerLine(l, line) === l, seen);
}

/** What this build brought to an install that last saw `from`, newest line first. */
export function linesSince(from: string, running: string, own: unknown = bundled): MissedLine[] {
  const now = lineOf(running);
  if (!now) return [];

  return lines(own, (l) => l !== from && newerLine(l, from) === l && newerLine(now, l) === now, new Set());
}

/** The scenes the full-page prompt plays, newest line first. */
export function scenesOf(missed: MissedLine[]): Scene[] {
  return missed.flatMap((l) => l.items.flatMap((h) => h.scene ?? [])).slice(0, SCENES);
}

/** How many release lines `offered` is ahead; a new major counts as very old. */
export function linesBehind(running: string, offered: string): number {
  const [a, b] = [lineOf(running), lineOf(offered)].map((l) => l?.split('.').map(Number));
  if (!a || !b) return 0;
  if (b[0]! > a[0]!) return OLD_LINES;

  return b[0] === a[0] ? Math.max(0, b[1]! - a[1]!) : 0;
}

/** Whole days from one date to another; null when either does not parse. */
export function daysBetween(from: string | null | undefined, to: string | number | null | undefined): number | null {
  if (!from || to === null || to === undefined) return null;
  const days = (new Date(to).getTime() - new Date(from).getTime()) / DAY;

  return Number.isFinite(days) ? Math.floor(days) : null;
}

export interface PromptInput {
  running: string;
  offered: string;
  /** The day the running build was made. */
  built: string | null;
  /** The day the offered version was released. */
  released: string | undefined;
  /** There is something to show for it. */
  hasHighlights: boolean;
  /** When a big prompt was last shown, in ms. */
  lastPrompt: number | null;
  now: number;
}

/**
 * Which big prompt this launch calls for: `old` for a version two or more
 * release lines behind, `behind` for one two weeks behind, or none. Never
 * without something to show, and at most once a week.
 */
export function promptFor({ running, offered, built, released, hasHighlights, lastPrompt, now }: PromptInput): 'old' | 'behind' | null {
  if (!hasHighlights) return null;
  // A clock moved back must not silence the prompt for good.
  if (lastPrompt !== null && lastPrompt <= now && now - lastPrompt < PROMPT_EVERY_DAYS * DAY) return null;
  if (linesBehind(running, offered) >= OLD_LINES) return 'old';
  const behind = daysBetween(built, released);

  return behind !== null && behind >= BEHIND_DAYS ? 'behind' : null;
}

/** Weeks since the build was made, once it is old enough to mention. */
export function weeksOld(built: string | null, now: number): number | null {
  const days = daysBetween(built, now);

  return days !== null && days >= AGE_DAYS ? Math.floor(days / 7) : null;
}

/**
 * The text colour for a big area of `fill`: the theme's own when it reads
 * (4.5:1), else whichever of the others reads best. A theme's accent, or one the
 * person or a plugin chose, can be too pale for the text meant for buttons.
 */
export function readableInk(fill: string, own: string, others: string[]): string {
  const ratio = (ink: string) => { try { return contrastRatio(parseColor(ink), parseColor(fill)); } catch { return 0; } };
  if (ratio(own) >= 4.5) return own;

  return [own, ...others].reduce((best, ink) => (ratio(ink) > ratio(best) ? ink : best));
}

const LS_PROMPTED = 'nekko_update_prompt_at';

export function lastPromptAt(): number | null {
  try {
    const at = Number(localStorage.getItem(LS_PROMPTED));

    return at > 0 ? at : null;
  } catch { return null; }
}

export function markPrompted(now: number): void {
  try { localStorage.setItem(LS_PROMPTED, String(now)); } catch { /* storage is off: it may ask again */ }
}

/** Show what an offered update brings, from the title bar. */
export const openMissedUpdates = () => window.dispatchEvent(new Event('nekko:missed-updates'));
