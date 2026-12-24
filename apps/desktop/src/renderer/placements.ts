import { useSyncExternalStore } from 'react';
import { placeOf, placesOf, type Placement, type SurfaceEntry } from '@nekko-agent/shared';
import { msg, tx } from './texts.js';

/*
 * Where the person moved pieces (#4336): the `placements` of their
 * customizations document, which the engine keeps and sync carries. A copy
 * stays on this computer for the first frame, like What shows.
 */

const KEY = 'nekko.placements';
const listeners = new Set<() => void>();
let current: Record<string, Placement> = read();

function read(): Record<string, Placement> {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

function publish(next: Record<string, Placement>) {
  current = next;
  try { window.localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* best effort */ }
  listeners.forEach((l) => l());
}

/** The engine's document arrived or changed (`customizations:changed`). */
export function takePlacements(next: Record<string, Placement> | null | undefined) {
  const clean = next && typeof next === 'object' ? next : {};
  if (JSON.stringify(clean) !== JSON.stringify(current)) publish(clean);
}

export function placements(): Record<string, Placement> {
  return current;
}

/** Moves a surface; null puts it back where it starts. Saved in the engine, which syncs it. */
export async function setPlacement(surface: string, slot: string | null): Promise<void> {
  const next = { ...current };
  if (slot) next[surface] = slot; else delete next[surface];
  publish(next);
  const doc = await window.nekko?.updateCustomizations?.({ placements: next });
  if (doc?.placements) takePlacements(doc.placements);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const EMPTY: Record<string, Placement> = {};

export function usePlacements(): Record<string, Placement> {
  return useSyncExternalStore(subscribe, () => current, () => EMPTY);
}

/** Where `surface` sits now. */
export function usePlaceOf(surface: { id: string; slots: readonly string[] } | null | undefined): string | null {
  const p = usePlacements();
  return surface ? placeOf(surface, p) : null;
}

/** The words for each place a piece can be moved to. */
export const PLACE_WORDS: Record<string, string> = {
  main: msg('Its own page'),
  'dock.monitors': msg('Monitors panel'),
  'chat.footer': msg('Under the message box'),
  'settings.section': msg('Settings › Plugins'),
  'chat.composer': msg('Message box'),
  'titlebar.end': msg('Title bar'),
  'statusbar.start': msg('Status bar, left'),
  'statusbar.end': msg('Status bar, right'),
};
export const placeWord = (slot: string) => (PLACE_WORDS[slot] ? tx(PLACE_WORDS[slot]) : slot);

/** A piece the person can move, where it sits, and whether they moved it. */
export type Movable = { surface: SurfaceEntry; places: string[]; place: string; moved: boolean };

/** The pieces that have more than one place: Effort, then each plugin panel, monitor and status bar item. */
export function movables(surfaces: readonly SurfaceEntry[], p: Record<string, Placement>): Movable[] {
  return surfaces
    .filter((s) => s.id === 'control.effort' || ((s.kind === 'panel' || s.kind === 'monitor' || s.kind === 'statusitem') && !!s.from && !!s.entry))
    .map((surface) => ({ surface, places: placesOf(surface), place: placeOf(surface, p) ?? '', moved: placeOf(surface, p) !== placesOf(surface)[0] }))
    .filter((m) => m.places.length > 1);
}
