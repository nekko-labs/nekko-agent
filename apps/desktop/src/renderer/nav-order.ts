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
 * 3: the Code and More groups (2026-12-09). 4: Plugins after Connectors (2026-12-10).
 */
export const NAV_ORDER_VERSION = 4;

/** A saved order brought up to `NAV_ORDER_VERSION`, one placement per version it missed. */
export function upgradeNavOrder<T extends string>(order: readonly T[], savedVersion = 1): T[] {
  let next = [...order];
  if (savedVersion < 2) next = placeGitUnderLibrary(next);
  if (savedVersion < 3) next = placeRailGroups(next);
  if (savedVersion < 4) next = placeAfter(next, 'plugins' as T, 'connectors' as T);
  return next;
}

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

export type RailGroupId = 'code' | 'more';

/**
 * The rail's two groups, as the phone's side panel has them (2026-12-09): Code
 * for the work around code, More for everything else. Each opens in place.
 */
export const RAIL_GROUPS: Record<RailGroupId, readonly string[]> = {
  code: ['git', 'workflows'],
  more: ['skills', 'connectors', 'plugins', 'fleet', 'training', 'design', 'memory'],
};

export const isRailGroup = (key: string): key is RailGroupId => key === 'code' || key === 'more';

/** The group a destination sits in, or null for one on the rail itself. */
export function railGroupOf(key: string): RailGroupId | null {
  return (Object.keys(RAIL_GROUPS) as RailGroupId[]).find((g) => RAIL_GROUPS[g].includes(key)) ?? null;
}

/** Always on the rail: Agents is home, and Settings is where hidden items come back. */
export const LOCKED_RAIL: readonly string[] = ['command', 'settings'];

/**
 * Whether the person keeps `key` (a destination or a group) on the rail. Every
 * item shows until it is hidden (right-click > Hide, or Settings > Appearance >
 * Sidebar). Hiding never disables the destination itself: the palette still goes there.
 */
export function railItemVisible(key: string, preferences?: Readonly<Record<string, boolean | undefined>>): boolean {
  return LOCKED_RAIL.includes(key) || preferences?.[key] !== false;
}

export interface RailNode<T extends string> { key: T; children?: T[] }

/**
 * The rail as drawn: top-level items in `order`, each group holding its shown
 * members in `order`. A group with nothing shown in it is left out.
 */
export function railTree<T extends string>(order: readonly T[], shown: (key: T) => boolean): RailNode<T>[] {
  const nodes: RailNode<T>[] = [];
  for (const key of order) {
    if (railGroupOf(key)) continue;
    if (!shown(key)) continue;
    if (isRailGroup(key)) {
      const children = order.filter((k) => RAIL_GROUPS[key].includes(k) && shown(k));
      if (children.length) nodes.push({ key, children });
    } else nodes.push({ key });
  }
  return nodes;
}

/** `key` moved to right after `anchor`, when both are there. */
export function placeAfter<T extends string>(order: readonly T[], key: T, anchor: T): T[] {
  if (!order.includes(key) || !order.includes(anchor)) return [...order];
  const next = order.filter((k) => k !== key);
  next.splice(next.indexOf(anchor) + 1, 0, key);
  return next;
}

/** Code right after Library and More right before Settings, everything else where it was. */
export function placeRailGroups<T extends string>(order: readonly T[]): T[] {
  const next = order.filter((v) => !isRailGroup(v));
  const library = next.indexOf('artifacts' as T);
  next.splice(library < 0 ? Math.min(1, next.length) : library + 1, 0, 'code' as T);
  const settings = next.indexOf('settings' as T);
  next.splice(settings < 0 ? next.length : settings, 0, 'more' as T);
  return next;
}

const GROUPS_KEY = 'nekko.railGroups';

/** Which groups were open, so the rail opens the same way next launch (closed until opened, as on the phone). */
export function rememberedOpenGroups(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): Record<RailGroupId, boolean> {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(GROUPS_KEY) ?? 'null');
    const open = (g: RailGroupId) => typeof saved === 'object' && saved !== null && (saved as Record<string, unknown>)[g] === true;
    return { code: open('code'), more: open('more') };
  } catch {
    return { code: false, more: false };
  }
}

export function rememberOpenGroups(open: Record<RailGroupId, boolean>, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(GROUPS_KEY, JSON.stringify(open)); } catch { /* storage blocked: groups start closed */ }
}
