import { useSyncExternalStore } from 'react';
import type { SurfaceEntry } from '@nekko-agent/shared';
import { useStore } from './store.js';
import { setLayoutArrangement } from './arrangement.js';

/*
 * Custom layouts (#4336): a plugin's page that draws the Agents page in its
 * sandboxed frame, while Nekko keeps the rail and the title bar. The choice is
 * the `layout` of the customizations document, which stays on this computer:
 * it never syncs or exports. A copy stays here for the first frame.
 *
 * A layout that is chosen but can't draw (its plugin is off or removed, safe
 * mode, or it didn't say it was ready) leaves Nekko's own Agents page; one
 * that failed this run stays off until the person tries it again.
 */

const KEY = 'nekko.layout';
const listeners = new Set<() => void>();
let chosen: string | null = read();
let failed: string | null = null;

function read(): string | null {
  try {
    const v = window.localStorage.getItem(KEY);
    return v && v.includes(':') ? v : null;
  } catch { return null; }
}

function emit() { listeners.forEach((l) => l()); }

function publish(next: string | null) {
  chosen = next;
  try {
    if (next) window.localStorage.setItem(KEY, next); else window.localStorage.removeItem(KEY);
  } catch { /* best effort */ }
  syncArrangement();
  emit();
}

/** The built-in arrangement the chosen layout names, if it is on (a layout names one, or a page). */
function syncArrangement() {
  const surfaces = useStore.getState().pluginSurfaces ?? NONE;
  setLayoutArrangement(surfaces.find((s) => s.kind === 'layout' && !!s.from && s.id === chosen)?.arrangement);
}

let following = false;

/**
 * The arrangement follows the chosen layout and the plugins: a layout's plugin may turn on or off
 * after it was chosen. Called once from the app root, not at import, since the store and this module
 * import each other through the simple mode.
 */
export function followArrangement() {
  if (following) return;
  following = true;
  useStore.subscribe(syncArrangement);
  syncArrangement();
}

/** The engine's document arrived or changed (`customizations:changed`). */
export function takeLayout(next: string | null | undefined) {
  const clean = typeof next === 'string' && next.includes(':') ? next : null;
  if (clean !== chosen) publish(clean);
}

/** Uses a plugin's layout on the Agents page, or Nekko's own with null. Kept on this computer. */
export async function setLayout(id: string | null): Promise<void> {
  failed = null;
  publish(id);
  const doc = await window.nekko?.updateCustomizations?.({ layout: id });
  if (doc) takeLayout(doc.layout);
}

/** The layout didn't draw: Nekko's page comes back until it's tried again. */
export function layoutFailed(id: string) {
  if (failed === id) return;
  failed = id;
  emit();
}

/** Draws the chosen layout again after it failed. */
export function retryLayout() {
  failed = null;
  emit();
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The chosen layout's id, and whether it failed this run. */
export function useLayoutChoice(): { chosen: string | null; failed: boolean } {
  const id = useSyncExternalStore(subscribe, () => chosen, () => null);
  const didFail = useSyncExternalStore(subscribe, () => failed !== null && failed === chosen, () => false);
  return { chosen: id, failed: didFail };
}

const NONE: SurfaceEntry[] = [];

/** The layouts the plugins that are on bring: a page, or a built-in arrangement. */
export function useLayouts(): SurfaceEntry[] {
  const surfaces = useStore((s) => s.pluginSurfaces) ?? NONE;
  return surfaces.filter((s) => s.kind === 'layout' && !!s.from && (!!s.entry || !!s.arrangement));
}

/** The page layout the Agents page draws now, or null for Nekko's own (an arrangement draws no page). */
export function useActiveLayout(): SurfaceEntry | null {
  const { chosen: id, failed: didFail } = useLayoutChoice();
  const layouts = useLayouts();
  if (!id || didFail) return null;
  return layouts.find((l) => l.id === id && !!l.entry) ?? null;
}
