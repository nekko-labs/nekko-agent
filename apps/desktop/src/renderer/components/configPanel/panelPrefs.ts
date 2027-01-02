/** What this device remembers about the Configurations panel: which places are pinned, and which panels stay open. */
export type KeptPane = 'folders' | 'workspace' | 'access' | 'approach';
export const KEPT_PANES: readonly KeptPane[] = ['folders', 'workspace', 'access', 'approach'];

export interface PanelPrefs {
  /** Places pinned under Run on, in order; null until the person changes them. */
  pins: string[] | null;
  kept: KeptPane[];
}

const KEY = 'nekko.configPanel';
/** This computer, Fleet and Sandbox beside the connected computers' own ids. */
export const HERE = 'here';
export const FLEET = 'fleet';
export const SANDBOX = 'sandbox';
/** Computers pinned before anyone has chosen: with this one they fill a row and a half. */
const FIRST_COMPUTERS = 4;

export function readPanelPrefs(): PanelPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<PanelPrefs> | null;
    return {
      pins: Array.isArray(raw?.pins) ? raw.pins.filter((x): x is string => typeof x === 'string') : null,
      kept: Array.isArray(raw?.kept) ? KEPT_PANES.filter((p) => raw.kept!.includes(p)) : [],
    };
  } catch { return { pins: null, kept: [] }; }
}

export function savePanelPrefs(prefs: PanelPrefs): void {
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* storage full or off: kept for this visit */ }
}

/** The pinned places that exist now, in order. This computer is always among them, first unless it was moved. */
export function pinnedPlaces(pins: string[] | null, computers: readonly string[], has: { fleet: boolean; sandbox: boolean }): string[] {
  const there = new Set([HERE, ...computers, ...(has.fleet ? [FLEET] : []), ...(has.sandbox ? [SANDBOX] : [])]);
  const wanted = pins ?? [HERE, ...computers.slice(0, FIRST_COMPUTERS), FLEET, SANDBOX];
  const shown = wanted.filter((id, i) => there.has(id) && wanted.indexOf(id) === i);
  return shown.includes(HERE) ? shown : [HERE, ...shown];
}

/** The saved list after the shown ones changed: places that are not here now (Fleet off, a computer away) keep their pin. */
export function withPins(pins: string[] | null, shown: readonly string[], next: readonly string[]): string[] {
  return [...next, ...(pins ?? []).filter((id) => !shown.includes(id) && !next.includes(id))];
}

/** `id` one step earlier (-1) or later (1). */
export function moved(list: readonly string[], id: string, by: -1 | 1): string[] {
  const at = list.indexOf(id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  next.splice(at, 1);
  next.splice(to, 0, id);
  return next;
}
