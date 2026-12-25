import { expect, it } from 'vitest';
import type { Kind } from './fleetArt.js';
import { CELL, fitAll, layoutFleet, neighbour, opening, panTo, READABLE, spotAt, zoomBy } from './mapLayout.js';

const KINDS: Kind[] = ['laptop', 'pc', 'server', 'vm'];
const fleet = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name: `Computer ${i}`, kind: KINDS[i % 4] }));
const view = { w: 900, h: 600 };
const apart = (l: ReturnType<typeof layoutFleet>) => {
  const seen = new Set(l.spots.map((s) => `${Math.round(s.x)} ${Math.round(s.y)}`));
  return seen.size === l.spots.length;
};

it('places every computer once, whatever the size of the fleet', () => {
  for (const n of [1, 3, 12, 13, 100, 2400]) {
    const l = layoutFleet(fleet(n), view);
    expect(l.spots).toHaveLength(n);
    expect(apart(l)).toBe(true);
    expect(l.spots.every((s) => s.x > 0 && s.x < l.w + 1 && s.y > 0 && s.y < l.h + 1)).toBe(true);
  }
});

it('opens a small fleet whole and a large one readable, from the top', () => {
  const few = layoutFleet(fleet(5), view), f = opening(few, view);
  expect(few.w * f.z).toBeLessThanOrEqual(view.w);
  expect(few.h * f.z).toBeLessThanOrEqual(view.h);
  const many = layoutFleet(fleet(2400), view), m = opening(many, view);
  expect(m.z * CELL.w).toBeGreaterThanOrEqual(READABLE);
  expect(many.h * m.z).toBeGreaterThan(view.h);
  expect(many.h * fitAll(many, view).z).toBeLessThanOrEqual(view.h);
});

it('keeps places when the list arrives in another order', () => {
  const list = fleet(40);
  expect(layoutFleet([...list].reverse(), view).spots).toEqual(layoutFleet(list, view).spots);
});

it('zooms around the pointer, and never loses the fleet', () => {
  const l = layoutFleet(fleet(40), view), v = opening(l, view), at = { x: 300, y: 200 };
  const z = zoomBy(v, 1.5, at, l, view);
  expect((at.x - z.x) / z.z).toBeCloseTo((at.x - v.x) / v.z);
  expect(zoomBy(v, 1e-6, at, l, view).z).toBeGreaterThan(0);
  expect(zoomBy(v, 1e6, at, l, view).z).toBe(2);
  expect(panTo({ ...v, x: -1e6, y: 1e6 }, l, view)).toEqual({ z: v.z, x: 80 - l.w * v.z, y: view.h - 80 });
});

it('finds the computer under the pointer, and the next one with an arrow key', () => {
  const l = layoutFleet(fleet(40), view), v = opening(l, view), s = l.spots[0];
  expect(spotAt(l, v, s.x * v.z + v.x, s.y * v.z + v.y)?.id).toBe(s.id);
  expect(spotAt(l, v, -500, -500)).toBeNull();
  expect(neighbour(l, null, 1, 0)?.id).toBe(s.id);
  expect(neighbour(l, s.id, 1, 0)?.id).toBe(l.spots[1].id);
  expect(neighbour(l, s.id, -1, 0)).toBeNull();
  // Every computer can be reached from the first with the arrows.
  const seen = new Set([s.id]), todo = [s.id];
  while (todo.length) { const id = todo.pop()!; for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const n = neighbour(l, id, x, y); if (n && !seen.has(n.id)) { seen.add(n.id); todo.push(n.id); } } }
  expect(seen.size).toBe(40);
});
