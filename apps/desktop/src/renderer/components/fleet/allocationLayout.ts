import { leaders, tiers, type Preference, type Tier } from '../../views/fleetRouting.js';
import type { Wire } from '../flow/flowLayout.js';
import type { FleetRow } from './fleetRows.js';

/*
 * Where Fleet's work goes, drawn as a flow (spec/desktop/connected-computers.md):
 * the sizes of task on the left, the computers that may take them, and the model
 * each one answers with. Plain data, so it is tested without a window.
 */

export const SIZE_W = 200, COMPUTER_W = 124, MODEL_W = 180;
const GAP = 170, ROW = 112;

export type SizeState = 'goes' | 'waits' | 'none';
export interface SizeSpot { size: Tier; x: number; y: number; state: SizeState; first: string[]; can: number }
export interface AllocationLayout {
  sizes: SizeSpot[];
  computers: { id: string; x: number; y: number; lit: boolean }[];
  models: { id: string; x: number; y: number; users: string[]; lit: boolean }[];
  wires: Wire[];
  width: number; height: number;
}
export type Pick = { computer?: string; size?: Tier; model?: string };

const curve = (x1: number, y1: number, x2: number, y2: number) => { const d = (x2 - x1) * 0.55; return `M${x1} ${y1}C${x1 + d} ${y1} ${x2 - d} ${y2} ${x2} ${y2}`; };

/** Whether a computer may ever be given a task of this size, free or not. */
export const takes = (r: FleetRow, size: Tier) => !!r.host?.model && !r.host.paused && tiers.indexOf(r.host.tier) >= tiers.indexOf(size);
/** Whether it could be given one now, as `dispatch` judges it: this computer's own quick tasks may run beside its person. */
const free = (r: FleetRow, size: Tier, here: string, loaded?: string[]) => takes(r, size) && (!loaded || loaded.includes(r.host!.model)) && (r.live === 'free' || (r.live === 'person' && r.id === here && size === 'Quick'));

export function layoutAllocation(rows: readonly FleetRow[], preference: Preference, here: string, pick: Pick = {}, /** The models each computer has loaded, once it said. */ loaded: Record<string, string[] | undefined> = {}): AllocationLayout {
  const cx = SIZE_W + GAP, mx = cx + COMPUTER_W + GAP, height = Math.max(3, rows.length) * ROW, top = (height - rows.length * ROW) / 2;
  const scoped = !!(pick.computer || pick.size || pick.model);
  const hit = (r: FleetRow) => (!pick.computer || r.id === pick.computer) && (!pick.size || takes(r, pick.size)) && (!pick.model || r.host?.model === pick.model);
  const at = new Map(rows.map((r, i) => [r.id, top + i * ROW]));
  const sizes = tiers.map((size, i): SizeSpot => {
    const now = rows.filter((r) => free(r, size, here, loaded[r.id])), can = rows.filter((r) => takes(r, size)).length;
    const first = leaders(now.map((r) => ({ id: r.id, name: r.name, ...r.host! })), size, preference).map((h) => h.id);
    return { size, x: 0, y: (height * (i + 0.5)) / tiers.length - 28, state: first.length ? 'goes' : can ? 'waits' : 'none', first, can };
  });
  const by = new Map<string, FleetRow[]>();
  for (const r of rows) if (r.host?.model) by.set(r.host.model, [...(by.get(r.host.model) ?? []), r]);
  const mean = (l: FleetRow[]) => l.reduce((t, r) => t + at.get(r.id)!, 0) / l.length;
  // Each model once, beside the middle of the computers that have it, and never two on one spot.
  let next = -Infinity;
  const models = [...by].map(([id, list]) => ({ id, list, y: mean(list) })).sort((a, b) => a.y - b.y || a.id.localeCompare(b.id)).map(({ id, list, y }) => {
    next = Math.max(y, next + 64);
    return { id, x: mx, y: next, users: list.map((r) => r.id), lit: !scoped || list.some(hit) };
  });
  const wires: Wire[] = [];
  for (const r of rows) {
    const y = at.get(r.id)! + 24, look = !scoped ? 'rest' : hit(r) ? 'lit' : 'dim';
    for (const s of sizes) if (takes(r, s.size)) {
      const leads = s.first.includes(r.id);
      wires.push({ key: `size:${s.size}:${r.id}`, kind: 'use', look: pick.size && pick.size !== s.size ? 'dim' : look, d: curve(SIZE_W - 14, s.y + 13, cx + 24, y), ends: [`s:${s.size}`, `c:${r.id}`], ...(leads ? { width: 2.4 } : {}) });
    }
    const m = models.find((x) => x.id === r.host?.model);
    if (m) wires.push({ key: `model:${r.id}`, kind: 'own', look, d: curve(cx + COMPUTER_W - 24, y, mx - 10, m.y + 24), ends: [`c:${r.id}`, `m:${m.id}`], run: r.live === 'working' });
  }
  return {
    sizes, models, wires, width: mx + MODEL_W, height: Math.max(height, next + 60),
    computers: rows.map((r) => ({ id: r.id, x: cx, y: at.get(r.id)!, lit: !scoped || hit(r) })),
  };
}
