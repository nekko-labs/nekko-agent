import type { Kind } from './fleetArt.js';

/**
 * Where everything sits on Fleet's map (#5856), kept apart from the canvas so
 * it can be tested without one. World units: one computer's cell is `CELL`
 * wide. Places come from the kind and the name, never from what a computer is
 * doing, so nothing moves while work comes and goes.
 */
export const CELL = { w: 176, h: 150 };
/** The smallest cell a big fleet opens with, in pixels: a computer in it is still recognisable. */
export const READABLE = 30;
/** Up to this many are laid out in one row per kind group, large, with every word showing. */
const FEW = 12;
const GAP = 36, MARGIN = 16, MAX_ZOOM = 2, MIN_ZOOM = 0.04;
export const ORDER: readonly Kind[] = ['laptop', 'pc', 'server', 'vm'];

export interface Size { w: number; h: number }
export interface View { z: number; x: number; y: number }
export interface Spot { id: string; x: number; y: number }
export interface KindGroup { kind: Kind; count: number; x: number; y: number; w: number; head: number }
export interface Layout { spots: Spot[]; groups: KindGroup[]; w: number; h: number; few: boolean }

export function layoutFleet(items: readonly { id: string; name: string; kind: Kind }[], view: Size): Layout {
  const sets = ORDER.map((kind) => ({ kind, list: items.filter((m) => m.kind === kind).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.id.localeCompare(b.id)) })).filter((s) => s.list.length);
  const spots: Spot[] = [], groups: KindGroup[] = [];
  if (items.length <= FEW) {
    // Kinds side by side, wrapping where that gives the largest drawings.
    const total = sets.reduce((w, s) => w + s.list.length * CELL.w + GAP, 0);
    const head = 34, rowH = CELL.h + head + GAP;
    let best = { z: 0, limit: total };
    for (let rows = 1; rows <= sets.length; rows++) {
      const limit = Math.max(total / rows, ...sets.map((s) => s.list.length * CELL.w));
      const z = Math.min(view.w / limit, view.h / (rows * rowH));
      if (z > best.z) best = { z, limit };
    }
    let x = 0, y = 0, w = 0;
    for (const s of sets) {
      const wide = s.list.length * CELL.w;
      if (x && x + wide > best.limit + 1) { x = 0; y += rowH; }
      groups.push({ kind: s.kind, count: s.list.length, x, y, w: wide, head });
      s.list.forEach((m, i) => spots.push({ id: m.id, x: x + (i + 0.5) * CELL.w, y: y + head + CELL.h / 2 }));
      x += wide + GAP; w = Math.max(w, x - GAP);
    }
    return { spots, groups, w, h: y + head + CELL.h, few: true };
  }
  // The largest cell that shows everyone, down to the readable one; past that the map scrolls.
  const inner = Math.max(1, view.w - MARGIN * 2);
  let px = READABLE, headPx = 40;
  for (let c = CELL.w; c >= READABLE; c -= 2) {
    const cols = Math.max(1, Math.floor(inner / c));
    const tall = sets.reduce((h, s) => h + headPx + Math.ceil(s.list.length / cols) * c * (CELL.h / CELL.w), 0);
    if (tall <= view.h - MARGIN) { px = c; break; }
  }
  const cols = Math.max(1, Math.floor(inner / px)), head = headPx * (CELL.w / px);
  let y = 0;
  for (const s of sets) {
    groups.push({ kind: s.kind, count: s.list.length, x: 0, y, w: cols * CELL.w, head });
    s.list.forEach((m, i) => spots.push({ id: m.id, x: ((i % cols) + 0.5) * CELL.w, y: y + head + (Math.floor(i / cols) + 0.5) * CELL.h }));
    y += head + Math.ceil(s.list.length / cols) * CELL.h;
  }
  return { spots, groups, w: cols * CELL.w, h: y, few: false };
}

/** Everything in view. */
export function fitAll(l: Layout, view: Size): View {
  const z = Math.max(0.001, Math.min((view.w - MARGIN * 2) / l.w, (view.h - MARGIN * 2) / l.h, 1.15));
  return { z, x: (view.w - l.w * z) / 2, y: (view.h - l.h * z) / 2 };
}

/** How the map opens: a few computers whole, a big fleet across the width from the top. */
export function opening(l: Layout, view: Size): View {
  if (l.few) return fitAll(l, view);
  return { z: (view.w - MARGIN * 2) / l.w, x: MARGIN, y: MARGIN / 2 };
}

/** Never further out than everything, or `MIN_ZOOM`. */
export function zoomBy(v: View, factor: number, at: { x: number; y: number }, l: Layout, view: Size): View {
  const z = Math.min(MAX_ZOOM, Math.max(Math.min(MIN_ZOOM, fitAll(l, view).z), v.z * factor)), k = z / v.z;
  return { z, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k };
}

/** Moved, with some of the fleet always left in view. */
export function panTo(v: View, l: Layout, view: Size): View {
  const keep = 80;
  return { z: v.z, x: Math.min(view.w - keep, Math.max(keep - l.w * v.z, v.x)), y: Math.min(view.h - keep, Math.max(keep - l.h * v.z, v.y)) };
}

export const centred = (s: Spot, z: number, view: Size): View => ({ z, x: view.w / 2 - s.x * z, y: view.h / 2 - s.y * z });

export function spotAt(l: Layout, v: View, x: number, y: number): Spot | null {
  const wx = (x - v.x) / v.z, wy = (y - v.y) / v.z;
  return l.spots.find((s) => Math.abs(s.x - wx) < CELL.w / 2 && Math.abs(s.y - wy) < CELL.h / 2) ?? null;
}

/** The computer an arrow key goes to from `from`; the first one when none is chosen. */
export function neighbour(l: Layout, from: string | null, dx: number, dy: number): Spot | null {
  const at = l.spots.find((s) => s.id === from);
  if (!at) return l.spots[0] ?? null;
  let best: Spot | null = null, least = Infinity;
  for (const s of l.spots) {
    const x = s.x - at.x, y = s.y - at.y, ahead = x * dx + y * dy;
    if (ahead < 1) continue;
    const cost = ahead + 3 * Math.abs(x * dy) + 3 * Math.abs(y * dx);
    if (cost < least) { best = s; least = cost; }
  }
  return best;
}
