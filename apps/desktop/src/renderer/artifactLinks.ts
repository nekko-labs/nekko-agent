/**
 * The link of a file that is not shared: an https page that hands the app a
 * `nekko-agent://` deep link, which opens the file in Library. It names a path, so
 * it works on your own computers only; a shared file's link is in shareService.ts.
 *
 * Pure, and unit-tested: the URL is the one part another program controls, so
 * what the route does with it is decided here and nowhere else.
 */

const LIBRARY_OPEN = 'nekko-agent://library/open';
/** Longer than any real path; a link past this is not one we made. */
const MAX_PATH = 4096;

/** A rooted path: `/home/me/a.html`, `C:\\Users\\me\\a.html` or `\\\\server\\share\\a.html`. */
const ABSOLUTE = /^(?:\/(?![\\/])|[A-Za-z]:[\\/]|\\\\[^\\/])/;
/** A Windows device path (`\\\\?\\`, `\\\\.\\`), or a server named with a port or login: never one we copied. */
const DEVICE = /^\\\\(?:[?.][\\/]|[^\\/]*@)/;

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

/**
 * The share a `nekko-agent://library/shared?id=<id>&k=<key>` link names (#4720), or null. The
 * link's page (nekkoagent.com/s/<id>) hands it over when someone picks Open in Nekko Agent; the
 * key came from that page's #fragment and goes nowhere but here.
 */
export function parseSharedLink(url: string): { id: string; key: string; ticket?: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'nekko-agent:' || parsed.host !== 'library') return null;
  if (parsed.pathname.replace(/\/+$/, '') !== '/shared') return null;
  const id = parsed.searchParams.get('id') ?? '';
  const key = parsed.searchParams.get('k') ?? '';
  const ticket = parsed.searchParams.get('ticket') ?? '';
  if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !/^[A-Za-z0-9_-]{43}$/.test(key)) return null;
  return /^[A-Za-z0-9_-]{43}$/.test(ticket) ? { id, key, ticket } : { id, key };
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
  if (!ABSOLUTE.test(path) || DEVICE.test(path)) return null;
  // A path that climbs out of where it starts is never one we copied.
  if (path.split(/[\\/]/).includes('..')) return null;
  return path;
}

/**
 * The computer a `\\\\server\\share` path is on, or null for a path on this one.
 * Windows signs in to that computer as soon as anything touches the path, so a
 * link to one asks first.
 */
export function pathServer(path: string): string | null {
  return /^\\\\([^\\/]+)/.exec(path)?.[1] ?? null;
}
