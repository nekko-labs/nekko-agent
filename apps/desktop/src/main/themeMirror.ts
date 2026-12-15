import { readFileSync } from 'fs';
import { mkdir, rename, writeFile } from 'fs/promises';
import { join } from 'path';

/*
 * The theme's paper and title-bar colours, kept in a small file in the user
 * data folder so the next launch can create its window in them (#5017). The
 * renderer is the only side that resolves the theme; without this the window
 * is the default dark until the page paints, whatever theme was saved. The
 * file is read by the main process, so every value is checked as hex only.
 */

export interface ThemeMirror {
  /** The window's background: the theme's resolved `--paper`. */
  paper: string;
  /** Behind the native buttons (Windows and Linux). */
  color: string;
  /** The button glyphs. */
  symbolColor: string;
}

export const THEME_MIRROR_FILE = 'theme-mirror.json';

const OPAQUE = /^#[0-9a-f]{6}$/i;
const WITH_ALPHA = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;

/** The mirror from untrusted data, or undefined unless every colour is hex. */
export function parseThemeMirror(value: unknown): ThemeMirror | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { paper, color, symbolColor } = value as Record<string, unknown>;
  if (typeof paper !== 'string' || !OPAQUE.test(paper)) return undefined;
  if (typeof color !== 'string' || !WITH_ALPHA.test(color)) return undefined;
  if (typeof symbolColor !== 'string' || !WITH_ALPHA.test(symbolColor)) return undefined;
  return { paper, color, symbolColor };
}

let lastWritten: string | undefined;
const jsonOf = (m: ThemeMirror) => JSON.stringify({ paper: m.paper, color: m.color, symbolColor: m.symbolColor });

/**
 * The saved mirror, read synchronously; undefined when missing, oversized or
 * invalid. It is also what is on disk, so the same value is not written again.
 */
export function readThemeMirror(dir: string): ThemeMirror | undefined {
  try {
    const raw = readFileSync(join(dir, THEME_MIRROR_FILE), 'utf8');
    if (raw.length > 512) return undefined;
    const mirror = parseThemeMirror(JSON.parse(raw));
    if (mirror) lastWritten = `${dir}\n${jsonOf(mirror)}`;
    return mirror;
  } catch {
    return undefined;
  }
}

/** Saves the mirror when it differs from the last one saved or read. Never throws. */
export async function writeThemeMirror(dir: string, value: unknown): Promise<boolean> {
  const mirror = parseThemeMirror(value);
  if (!mirror) return false;
  const json = jsonOf(mirror);
  const key = `${dir}\n${json}`;
  if (key === lastWritten) return false;
  try {
    await mkdir(dir, { recursive: true });
    const file = join(dir, THEME_MIRROR_FILE);
    await writeFile(`${file}.tmp`, json);
    await rename(`${file}.tmp`, file);
    lastWritten = key;
    return true;
  } catch {
    return false;
  }
}

/** For tests: forget what was last written. */
export function resetThemeMirrorCache(): void {
  lastWritten = undefined;
}
