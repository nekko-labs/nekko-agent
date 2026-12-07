export function navOrder<T extends string>(all: readonly T[], saved?: readonly string[]): T[] {
  return [...new Set([...(Array.isArray(saved) ? saved.filter((v): v is T => all.includes(v as T)) : []), ...all])];
}

export function moveNav<T extends string>(order: readonly T[], from: T, to: T): T[] {
  const a = order.indexOf(from), b = order.indexOf(to);
  if (a < 0 || b < 0 || a === b) return [...order];
  const next = [...order];
  next.splice(a, 1);
  next.splice(b, 0, from);
  return next;
}

/**
 * Bumped when a default placement must reach rail orders people already saved
 * (`settings.navOrderVersion`). 2: Git moved under Library (2026-12-06).
 */
export const NAV_ORDER_VERSION = 2;

/** Git right under Library, everything else where it was. An order without either is returned as is. */
export function placeGitUnderLibrary<T extends string>(order: readonly T[]): T[] {
  const rest = order.filter((v) => v !== 'git');
  const at = rest.indexOf('artifacts' as T);
  if (at < 0 || rest.length === order.length) return [...order];
  return [...rest.slice(0, at + 1), 'git' as T, ...rest.slice(at + 1)];
}

const RAIL_KEY = 'nekko.rail';

/** The rail's destinations as they last showed, so the next launch draws the rail before settings arrive. */
export function rememberRail(views: readonly string[], storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(RAIL_KEY, JSON.stringify(views)); } catch { /* storage blocked: the next launch uses the defaults */ }
}

/** The remembered rail, limited to destinations that still exist, or null when there is none. */
export function rememberedRail<T extends string>(all: readonly T[], storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): T[] | null {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(RAIL_KEY) ?? 'null');
    if (!Array.isArray(saved)) return null;
    const views = [...new Set(saved.filter((v): v is T => all.includes(v as T)))];
    return views.length ? views : null;
  } catch {
    return null;
  }
}

/** Hiding a shortcut never disables the destination itself. */
export function sidebarViewVisible(view: string, preferences?: { skills?: boolean; connectors?: boolean }): boolean {
  return view === 'skills' || view === 'connectors' ? preferences?.[view] === true : true;
}
