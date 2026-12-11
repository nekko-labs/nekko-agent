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
} as const;

/** A share's id: 22 URL-safe base64 characters (128 random bits). */
export const SHARE_ID = /^[A-Za-z0-9_-]{22}$/;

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
