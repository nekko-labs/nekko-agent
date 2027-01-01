import { expect, it } from 'vitest';
import { here } from '../../views/fleetRouting.js';
import { layoutAllocation } from './allocationLayout.js';
import type { FleetRow } from './fleetRows.js';

const row = (id: string, tier: 'Quick' | 'Standard' | 'Heavy' | null, over: Partial<FleetRow> = {}, host: object = {}): FleetRow => ({
  id, name: id, online: true, kind: 'pc', live: 'free', ...(tier ? { host: { model: `m-${tier}`, tier, dedicated: false, ...host } } : {}), ...over,
});
const size = (l: ReturnType<typeof layoutAllocation>, s: string) => l.sizes.find((x) => x.size === s)!;

it('joins each size of task to every computer large enough for it, and each to its model once', () => {
  const l = layoutAllocation([row('small', 'Quick'), row('big', 'Heavy'), row('twin', 'Heavy'), row('new', null)], 'Balanced', here);
  expect(l.wires.map((w) => w.key).filter((k) => k.startsWith('size:')).sort()).toEqual(['size:Heavy:big', 'size:Heavy:twin', 'size:Quick:big', 'size:Quick:small', 'size:Quick:twin', 'size:Standard:big', 'size:Standard:twin']);
  expect(l.models.map((m) => [m.id, m.users.length])).toEqual([['m-Quick', 1], ['m-Heavy', 2]]);
  expect(size(l, 'Quick').first).toEqual(['small']);
  // Equals share it.
  expect(size(l, 'Heavy').first).toEqual(['big', 'twin']);
});
it('says when a size waits and when nothing takes it', () => {
  const l = layoutAllocation([row('busy', 'Standard', { live: 'working' }), row('off', 'Heavy', {}, { paused: true })], 'Balanced', here);
  expect(l.sizes.map((s) => s.state)).toEqual(['waits', 'waits', 'none']);
});
it('is first in line only with its model loaded, once that is known', () => {
  const rows = [row('a', 'Heavy')];
  expect(size(layoutAllocation(rows, 'Balanced', here, {}, { a: [] }), 'Heavy').state).toBe('waits');
  expect(size(layoutAllocation(rows, 'Balanced', here, {}, { a: ['m-Heavy'] }), 'Heavy').state).toBe('goes');
});
it('follows the routing, and gives this computer its own quick tasks while it is used', () => {
  const rows = [row('server', 'Heavy', {}, { dedicated: true }), row('mine', 'Heavy')];
  expect(size(layoutAllocation(rows, 'Dedicated', here), 'Heavy').first).toEqual(['server']);
  expect(size(layoutAllocation(rows, 'Personal', here), 'Heavy').first).toEqual(['mine']);
  const used = layoutAllocation([row(here, 'Standard', { live: 'person' })], 'Balanced', here);
  expect(used.sizes.map((s) => s.state)).toEqual(['goes', 'waits', 'none']);
});
it('lights only what belongs to a pick, and lays no two models on one spot', () => {
  const rows = Array.from({ length: 6 }, (_, i) => row(`c${i}`, 'Heavy', {}, { model: `m${i}` }));
  const l = layoutAllocation(rows, 'Balanced', here, { computer: 'c2' });
  expect(l.computers.filter((c) => c.lit).map((c) => c.id)).toEqual(['c2']);
  expect(new Set(l.wires.filter((w) => w.look === 'lit').map((w) => w.ends[w.key.startsWith('size') ? 1 : 0]))).toEqual(new Set(['c:c2']));
  for (let i = 1; i < 6; i++) expect(l.models[i].y - l.models[i - 1].y).toBeGreaterThanOrEqual(64);
  expect(layoutAllocation([], 'Balanced', here).sizes.every((s) => s.state === 'none')).toBe(true);
});
