import { useSyncExternalStore } from 'react';
import { placeOf, type Placement } from '@nekko-agent/shared';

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
