/**
 * The link an artifact or design copies for this computer: a `nekko-agent://`
 * deep link that opens the file in Library here. It names a path, so it works
 * on the computer that made it and nowhere else; sharing with other people is
 * a different link (see artifactShare.ts).
 *
 * Pure, and unit-tested: the URL is the one part another program controls, so
 * what the route does with it is decided here and nowhere else.
 */

const LIBRARY_OPEN = 'nekko-agent://library/open';
/** Longer than any real path; a link past this is not one we made. */
const MAX_PATH = 4096;

/** A rooted path: `/home/me/a.html`, `C:\\Users\\me\\a.html` or `\\\\server\\share\\a.html`. */
const ABSOLUTE = /^(?:\/(?!\/)|[A-Za-z]:[\\/]|\\\\[^\\/])/;

/** The website page that hands a Library link to the app (apps/website/open.html). */
export const SITE_OPEN = 'https://nekkoagent.com/open';

/**
 * The link Copy link copies when the file is not shared: an https URL anyone
 * can click, which opens the file in Library on the computer that made it. The
 * path rides in the #fragment, so it never reaches the website's server or logs.
 */
export function openLink(path: string): string {
  return `${SITE_OPEN}#path=${encodeURIComponent(path)}`;
}

/** The link that opens `path` in Library on this computer. */
export function artifactLink(path: string): string {
  return `${LIBRARY_OPEN}?path=${encodeURIComponent(path)}`;
}

/** The absolute path a Library link names, or null when the URL is anything else or the path is unsafe to open. */
export function parseArtifactLink(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'nekko-agent:' || parsed.host !== 'library') return null;
  if (parsed.pathname.replace(/\/+$/, '') !== '/open') return null;
  const path = parsed.searchParams.get('path');
  if (!path || path.length > MAX_PATH || path.includes('\0')) return null;
  if (!ABSOLUTE.test(path)) return null;
  // A path that climbs out of where it starts is never one we copied.
  if (path.split(/[\\/]/).includes('..')) return null;
  return path;
}
