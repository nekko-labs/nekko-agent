/*
 * The surface registry (#4332, was CUI-6). The official half is generated from
 * crates/nekko-plugins (`OFFICIAL_SURFACES`); plugins' panels, monitors and
 * commands arrive from the engine (`plugins:surfaces`). Ids are
 * `<kind>.<name>` for official surfaces and `<plugin id>:<part>` for a plugin's.
 */
import { OFFICIAL_SURFACES, type SurfaceEntry, type SurfaceKind, type SurfaceSlot } from './nekko-plugin.generated.js';

const OFFICIAL_BY_ID = new Map(OFFICIAL_SURFACES.map((s) => [s.id, s]));

/** An official surface by id, or undefined for one nobody registers. */
export function officialSurface(id: string): SurfaceEntry | undefined {
  return OFFICIAL_BY_ID.get(id);
}

/** The official surfaces of one kind that may sit in `slot`, in registry order. */
export function officialSurfaces(kind: SurfaceKind, slot?: SurfaceSlot): SurfaceEntry[] {
  return OFFICIAL_SURFACES.filter((s) => s.kind === kind && (!slot || s.slots.includes(slot)));
}

/** The part after `<kind>.`: `view.models` is `models`. */
export function surfaceName(id: string): string {
  const dot = id.indexOf('.');
  return dot < 0 ? id : id.slice(dot + 1);
}

/** A plugin's surface id (`<plugin id>:<part>`); official ids never hold a colon. */
export function isPluginSurfaceId(id: string): boolean {
  const at = id.indexOf(':');
  return at > 0 && at < id.length - 1;
}

/** The plugin a surface id names, when it is a plugin's. */
export function surfacePlugin(id: string): string | null {
  return isPluginSurfaceId(id) ? id.slice(0, id.indexOf(':')) : null;
}

/**
 * The `allowed` check `resolveSlots` takes, over a registry: official plus
 * whatever plugins are on. An id the registry doesn't know may sit nowhere.
 */
export function slotAllowed(registry: readonly SurfaceEntry[] = OFFICIAL_SURFACES): (surface: string, slot: string) => boolean {
  const byId = new Map(registry.map((s) => [s.id, s]));
  return (surface, slot) => byId.get(surface)?.slots.includes(slot as SurfaceSlot) ?? false;
}
