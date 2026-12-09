import { join } from 'node:path';
import type { PluginManifest } from '@nekko-agent/shared';

/*
 * The mod sandbox's outer walls (spec platform/plugins, decision 0032).
 * Mod surfaces load from nekko-mod://<id>/ into frames with an opaque origin;
 * these decide what that origin may load and which file a request reaches.
 * Packages are read and checked by the engine (crates/nekko-plugins); this is
 * the desktop's own guard on each request.
 */

export const MOD_SCHEME = 'nekko-mod';

const ID = /^[a-z0-9]+(\.[a-z0-9-]+)+$/;
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/;
// The package's own metadata, never served to a frame.
const METADATA = new Set(['nekko.json', 'SIGNATURES']);

/** A relative path that stays inside the package (the same rule as the engine's `safe_package_path`). */
function safePackagePath(p: string): boolean {
  if (!p || p.length > 512 || p.startsWith('/') || p.includes('\\') || p.includes(':') || /[\u0000-\u001f\u007f]/.test(p)) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** The content policy for a mod's pages: its own files only, and the network only to declared hosts under the network permission. */
export function modCsp(manifest: Pick<PluginManifest, 'permissions' | 'network'>): string {
  const hosts = manifest.permissions.includes('network') ? manifest.network.hosts.filter((h) => HOST.test(h)) : [];
  const connect = hosts.length ? hosts.map((h) => `https://${h}`).join(' ') : "'none'";
  return `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src ${connect}; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'`;
}

/** The file a nekko-mod:// request reaches under `root/<id>/`, or null for anything outside it or the package's own metadata. */
export function resolveModPath(root: string, url: string): string | null {
  let parsed: URL;
  let rel: string;
  try {
    parsed = new URL(url);
    rel = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  } catch {
    return null;
  }
  if (parsed.protocol !== `${MOD_SCHEME}:` || !ID.test(parsed.hostname) || !safePackagePath(rel)) return null;
  if (METADATA.has(rel)) return null;
  return join(root, parsed.hostname, ...rel.split('/'));
}
