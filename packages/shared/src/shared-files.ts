/**
 * Files other people shared with you, opened from a share link in the app (#4720). The renderer
 * fetches and unlocks the sealed file; the main process keeps the copy under
 * `{userData}/shared-with-you/<share id>/` so Library can open it like any other file.
 *
 * Channels the host answers itself; they never reach the engine.
 */
export const SHARED_FILE_CHANNELS = {
  /** Save an unlocked shared file's bytes as the copy for that share; answers the file's path. */
  save: 'sharedFile:save',
  /** Every copy kept, for Library's Shared with you files (#4728). */
  list: 'sharedFile:list',
  /** Forget one share's copy (Remove from Library). */
  remove: 'sharedFile:remove',
} as const;

/** A share's id: 22 URL-safe base64 characters (128 random bits). */
export const SHARE_ID = /^[A-Za-z0-9_-]{22}$/;
/** A share link's key: 43 URL-safe base64 characters (256 bits). */
export const SHARE_KEY = /^[A-Za-z0-9_-]{43}$/;

/**
 * What is kept beside a shared copy (#4728), in `.share.json` in its folder: the link's key, so
 * Library can fetch a newer version and offer View on the web, and which version the copy is.
 */
export interface SharedCopyMeta {
  key: string;
  /** Nekko Cloud's revision of the share when this copy was unlocked. */
  revision: number;
  /** What the account that opened it may do (#4678); a copy kept before Can edit has none and is read-only. */
  role?: 'viewer' | 'editor';
  /** Digest of the bytes Nekko Cloud has at `revision`. A copy whose bytes differ holds an edit not sent yet. */
  sent?: string;
}

/** One kept copy, as Library lists it. */
export interface SharedCopy extends SharedCopyMeta {
  id: string;
  /** The file's name, as the person who shared it named it (made safe). */
  name: string;
  path: string;
  /** When this copy was saved, epoch ms. */
  savedAt: number;
}

/** Largest copy kept, a little over the 10 MB a share may hold sealed. */
export const SHARED_FILE_MAX_BYTES = 11 * 1024 * 1024;

/**
 * A shared file's name made safe to write on any system: no folders, no characters Windows
 * refuses, no reserved device names, no leading or trailing dots and spaces, at most 120 characters.
 */
export function safeSharedName(name: string): string {
  const base = String(name).split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  let out = base.replace(/[<>:"|?*\u0000-\u001f\u007f]/g, '_');
  // Dots and spaces off both ends, in one pass each: a trailing-anchored regex is slow on long runs.
  const edge = (c: string) => c === '.' || /\s/.test(c);
  let start = 0;
  let end = out.length;
  while (start < end && edge(out[start])) start++;
  while (end > start && edge(out[end - 1])) end--;
  out = out.slice(start, end);
  if (out.length > 120) {
    const ext = /\.[A-Za-z0-9]{1,8}$/.exec(out)?.[0] ?? '';
    out = out.slice(0, 120 - ext.length) + ext;
  }
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(out)) out = '_' + out;
  return out || 'shared-file';
}
