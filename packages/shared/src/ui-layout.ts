/*
 * Layout and customization documents (spec platform/plugins). A layout
 * names which surfaces fill each slot. A person's own preferences are the
 * customizations document (customizations.ts, #4335). Parsers never throw;
 * bad fields fall back to defaults so a damaged document can never blank the app.
 */

/** Same values as Simple mode's SimpleVisibility: both modes, Expert only, or neither. */
export type SlotVisibility = 'show' | 'expert' | 'hide';

export interface LayoutDoc {
  id: string;
  name: string;
  /** Slot id to the surface ids it holds, in order. */
  slots: Record<string, string[]>;
  visibility: Record<string, SlotVisibility>;
  board?: { arrangement?: string; zones?: number };
  /** A theme preset id, or null to use the person's theme. */
  theme: string | null;
}

/** Where a person moved a surface: a slot in any layout, or in one layout only. */
export type Placement = string | { slot: string; layout?: string };

const VIS = new Set<string>(['show', 'expert', 'hide']);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => str(x)) : []);
const json = (raw: unknown): unknown => {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return null; }
};
// Assigning a "__proto__" key on a plain object would set its prototype, so collect into a prototype-free one.
const record = <T>(v: unknown, keep: (x: unknown) => x is T): Record<string, T> => {
  const out: Record<string, T> = Object.create(null);
  if (isObj(v)) for (const [k, x] of Object.entries(v)) if (str(k) && keep(x)) out[k] = x;
  return { ...out };
};
const isVis = (x: unknown): x is SlotVisibility => typeof x === 'string' && VIS.has(x);

export function parseLayoutDoc(raw: unknown): LayoutDoc | null {
  const v = json(raw);
  if (!isObj(v) || !str(v.id, 128) || !str(v.name) || !isObj(v.slots)) return null;
  const slots = record(v.slots, Array.isArray);
  for (const k of Object.keys(slots)) slots[k] = strings(slots[k]);
  const doc: LayoutDoc = { id: v.id, name: v.name, slots, visibility: record(v.visibility, isVis), theme: str(v.theme) ? v.theme : null };
  if (isObj(v.board)) {
    doc.board = {};
    if (str(v.board.arrangement, 32)) doc.board.arrangement = v.board.arrangement;
    if (Number.isInteger(v.board.zones) && (v.board.zones as number) >= 1 && (v.board.zones as number) <= 64) doc.board.zones = v.board.zones as number;
  }
  return doc;
}

/**
 * What each slot shows: the layout's contents, then mod default placements,
 * then the person's placements. A surface sits in one slot at a time. A
 * placement the registry refuses, or naming a slot or surface that does not
 * exist, is ignored here and left in the document, so it returns if they do.
 */
export function resolveSlots(
  layout: LayoutDoc,
  opts: { modDefaults?: Record<string, string>; placements?: Record<string, Placement>; allowed: (surface: string, slot: string) => boolean },
): Record<string, string[]> {
  const out: Record<string, string[]> = Object.create(null);
  const where = new Map<string, string>();
  for (const [slot, list] of Object.entries(layout.slots)) {
    out[slot] = [];
    for (const s of list) if (!where.has(s)) { where.set(s, slot); out[slot].push(s); }
  }
  const move = (surface: string, slot: string) => {
    if (!Object.hasOwn(out, slot) || !opts.allowed(surface, slot)) return;
    const from = where.get(surface);
    if (from === slot) return;
    if (from) out[from] = out[from].filter((s) => s !== surface);
    out[slot].push(surface);
    where.set(surface, slot);
  };
  for (const [surface, slot] of Object.entries(opts.modDefaults ?? {})) if (!where.has(surface)) move(surface, slot);
  for (const [surface, p] of Object.entries(opts.placements ?? {})) {
    const slot = typeof p === 'string' ? p : p.layout === undefined || p.layout === layout.id ? p.slot : null;
    // Only surfaces the layout or a mod put somewhere exist on this screen.
    if (slot && where.has(surface)) move(surface, slot);
  }
  return { ...out };
}

/**
 * Where a surface sits (#4336): the person's placement when it names one of
 * the surface's own slots, else the first slot it declares. `board.pane` is
 * not a place: a panel that may sit on the wall is always offered in the
 * wall's + menu, and placed panels go where the other slots say. Null: only
 * the wall.
 */
export function placeOf(surface: { id: string; slots: readonly string[] }, placements: Record<string, Placement> | null | undefined): string | null {
  const places = surface.slots.filter((s) => s !== 'board.pane');
  const p = placements?.[surface.id];
  const chosen = typeof p === 'string' ? p : p && p.layout === undefined ? p.slot : null;
  if (chosen && places.includes(chosen)) return chosen;
  return places[0] ?? null;
}

/** The places a person may move a surface to: its own slots but the wall. Moving needs two. */
export function placesOf(surface: { slots: readonly string[] }): string[] {
  return surface.slots.filter((s) => s !== 'board.pane');
}
