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
