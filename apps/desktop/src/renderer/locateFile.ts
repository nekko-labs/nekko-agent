import type { LocatedFile } from '@nekko-agent/shared';
import { mainCheckoutPath } from './artifactPaths.js';
import { DESIGNS_FOLDER, readProjectDesignFolders } from './artifactsIndex.js';

/**
 * Finding a file that is not where a link or a saved window says it is (#3210):
 * its git worktree was removed after merging, or a reply named it by its bare
 * name and the link guessed the chat folder. Listings only: nothing is opened.
 */

export type ListDir = (path: string) => Promise<Array<{ name: string; path: string; dir: boolean }>>;

function split(path: string): [string, string] {
  const p = path.replaceAll('\\', '/').replace(/\/+$/, '');
  const slash = p.lastIndexOf('/');
  return slash < 0 ? ['', p] : [p.slice(0, slash), p.slice(slash + 1)];
}

/** True when the file's folder lists it, false when it doesn't or the folder is gone, null when it has no folder. */
export async function fileListed(path: string, listDir: ListDir): Promise<boolean | null> {
  const [dir, name] = split(path);
  if (!dir || !name) return null;
  try {
    const listed = await listDir(dir);
    return Array.isArray(listed) && listed.some((e) => String(e?.name ?? '').toLowerCase() === name.toLowerCase());
  } catch {
    return false;
  }
}

/** Pages, pictures and documents a chat makes: the files worth looking for by name in a designs folder. */
const MADE_FILE = /\.(?:html?|svg|png|jpe?g|gif|webp|avif|pdf|md)$/i;

/** The project a path belongs to for the designs search: the folder, or the one above its designs folder. */
function projectOf(dir: string): string {
  const parts = dir.split('/');
  const at = parts.findIndex((p) => p.toLowerCase() === DESIGNS_FOLDER);
  return at > 0 ? parts.slice(0, at).join('/') : dir;
}

/**
 * Where a missing file is now, or null:
 * 1. the same place in the repo's main checkout, when it was in a git worktree;
 * 2. for a page, picture or document, a file of the same name in the designs
 *    folder of its folder or of a project one level inside it (a chat folder
 *    is often the parent of many repos, each with its own `nekko-designs/`).
 */
export async function locateMovedFile(path: string, listDir: ListDir): Promise<string | null> {
  const main = mainCheckoutPath(path);
  if (main && (await fileListed(main, listDir))) return main;
  const [dir, name] = split(path);
  if (!dir || !MADE_FILE.test(name)) return null;
  const roots = [...new Set([projectOf(dir), ...(main ? [projectOf(split(main)[0])] : [])])];
  for (const root of roots) {
    const folders = await readProjectDesignFolders(listDir, { name: '', path: root });
    for (const folder of folders) {
      const hit = folder.files.find((f) => f.name.toLowerCase() === name.toLowerCase());
      if (hit) return hit.path.replaceAll('\\', '/');
    }
  }
  return null;
}

/**
 * The whole chain for a file that is not where a link says (#4465). In order:
 * the folder listings above, then the engine's `repo:locate` (the repo's other
 * worktrees, then git as last fetched, copied read-only into the app's cache,
 * then the copy kept when a reply showed the file).
 * It runs when a link is opened or a read has already failed, never on a render.
 * Only a found file is remembered for the run; "nowhere" is asked again after a minute.
 */

export type LocateRepo = (request: { path: string; made: boolean }) => Promise<LocatedFile>;

export interface FoundFile {
  /** Where to open it. */
  path: string;
  /** Where it came from, one line; null for a file found in a folder listing (it is a real file on disk). */
  from: string | null;
  /** Copies out of git are never written to. */
  readOnly: boolean;
  /** A listing hit may repoint the window; a worktree or git copy opens in place and says where it is from. */
  source: 'listing' | 'worktree' | 'git' | 'kept';
}

export interface NotFound {
  /** What was looked at, as one short sentence. */
  checked: string;
}

export type LocateOutcome = { found: FoundFile } | { found: null; notFound: NotFound };

const MB = 1024 * 1024;

/** The sentence under the dead end: what was looked at, and nothing that was not. */
export function checkedSentence(result: Extract<LocatedFile, { found: false }> | null): string {
  const base = 'Checked this folder and the designs folders nearby';
  if (!result) return `${base}.`;
  const { repos } = result.checked;
  if (result.tooLarge) {
    const mb = Math.max(1, Math.round(result.tooLarge.bytes / MB));
    return `It is in git (${result.tooLarge.ref}) but too large to open here (${mb} MB).`;
  }
  if (!repos) return `${base}. It is not in a git repo Nekko could find.`;
  return `${base}, the repo's other worktrees and its git history.`;
}

const asked = new Map<string, { at: number; out: Promise<LocateOutcome> }>();
const NOWHERE_MS = 60_000;

/** Forget what the chain remembered (tests, and a file the person says changed). */
export function resetLocateCache(): void {
  asked.clear();
}

/**
 * Where a file is, or what was checked. `listDir` reads folders; `locateRepo` is the engine call (absent
 * in a host that does not have it: the chain then stops after the listings, and says so).
 */
export function locateFile(path: string, listDir: ListDir, locateRepo?: LocateRepo, now = Date.now()): Promise<LocateOutcome> {
  const key = path.replaceAll('\\', '/').toLowerCase();
  const hit = asked.get(key);
  if (hit && now - hit.at < NOWHERE_MS) return hit.out;
  const out = (async (): Promise<LocateOutcome> => {
    const moved = await locateMovedFile(path, listDir);
    if (moved) return { found: { path: moved, from: null, readOnly: false, source: 'listing' } };
    if (!locateRepo) return { found: null, notFound: { checked: checkedSentence(null) } };
    let got: LocatedFile;
    try {
      got = await locateRepo({ path: path.replaceAll('\\', '/'), made: MADE_FILE.test(split(path)[1]) });
    } catch {
      return { found: null, notFound: { checked: checkedSentence(null) } };
    }
    if (got?.found) {
      return { found: { path: got.path, from: got.label, readOnly: got.readOnly, source: got.source } };
    }
    return { found: null, notFound: { checked: checkedSentence(got ?? null) } };
  })();
  asked.set(key, { at: now, out });
  void out.then((r) => { if (r.found) asked.set(key, { at: Infinity, out }); });
  return out;
}
