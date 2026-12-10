/*
 * Where a plugin's sandboxed frames load from (spec platform/plugins, #4333).
 * Mod surfaces load from nekko-mod://<plugin id>/<path> into frames with an
 * opaque origin. Which file a request reaches and the content policy it is
 * served under are the engine's (crates/nekko-plugins/src/sandbox.rs,
 * `plugins:asset`); main only passes requests through (main/modProtocol.ts).
 * Shared by main and the renderer, so it imports nothing.
 */

export const MOD_SCHEME = 'nekko-mod';

const ID = /^[a-z0-9]+(\.[a-z0-9-]+)+$/;

/** The address a plugin surface's frame loads, or null for an id or entry that can't be one. */
export function modFrameUrl(plugin: string, entry: string): string | null {
  if (!ID.test(plugin) || !entry || entry.startsWith('/') || entry.includes('\\') || entry.split('/').some((s) => s === '' || s === '.' || s === '..')) return null;
  return `${MOD_SCHEME}://${plugin}/${entry.split('/').map(encodeURIComponent).join('/')}`;
}

/** The plugin id and package path a nekko-mod:// request names, or null. */
export function modRequest(url: string): { plugin: string; path: string } | null {
  let parsed: URL;
  let path: string;
  try {
    parsed = new URL(url);
    path = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  } catch {
    return null;
  }
  if (parsed.protocol !== `${MOD_SCHEME}:` || !ID.test(parsed.hostname) || !path) return null;
  return { plugin: parsed.hostname, path };
}

/** The plugin a nekko-mod:// address belongs to; '' for one that names none; null for any other address. */
function owner(url: string | null | undefined): string | null {
  if (!url || !url.toLowerCase().startsWith(`${MOD_SCHEME}:`)) return null;
  return modRequest(url)?.plugin ?? '';
}

/**
 * Whether a frame may navigate from `from` to `to` (#4337). A plugin's frame
 * stays inside its own plugin's files, whoever starts the navigation: it can't
 * carry data off in an address, or hand its bridge to another page. Any other
 * frame (the app's own, the Browser pane) is not this rule's business.
 */
export function modNavigationAllowed(from: string | null | undefined, to: string, initiator?: string | null): boolean {
  const dest = owner(to);
  for (const o of [owner(from), owner(initiator)]) {
    if (o !== null && (o === '' || dest !== o)) return false;
  }
  return true;
}
