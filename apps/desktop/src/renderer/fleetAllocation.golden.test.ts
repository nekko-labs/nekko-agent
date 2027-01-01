import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { layoutAllocation } from './components/fleet/allocationLayout.js';
import { liveOf, type FleetRow, type HostPart } from './components/fleet/fleetRows.js';
import { whenOf } from './components/fleet/WhenPicker.js';
import { here, tiers, type Activity, type Preference } from './views/fleetRouting.js';

/**
 * Where Fleet's work goes, as this window works it out, for the daemon to
 * answer the phones the same way (`crates/nekkod/src/fleet_allocation.rs`
 * reads the file this writes with UPDATE_GOLDEN=1).
 */
const FILE = join(__dirname, '..', '..', '..', '..', 'crates', 'nekkod', 'tests', 'golden', 'fleet-allocation.json');

/** The same numbers each time. */
function dice(seed: number) {
  let n = seed;
  return <T,>(of: readonly T[]): T => { n = (n * 1103515245 + 12345) % 2147483648; return of[Math.floor((n / 2147483648) * of.length)]; };
}
/** What `seen` (fleetRouting.ts) makes of an `activity:state`. */
const activityOf = (a: Record<string, unknown> | null): Activity | null => !a ? null : a.chatActive === true ? 'working' : (a.strain as unknown[]).length ? 'strained' : a.userActive === true ? 'person' : 'free';

function cases() {
  const pick = dice(6197);
  const hours = [undefined, undefined, { days: [0, 1, 2, 3, 4, 5, 6], from: '18:00', to: '08:00' }, { days: [4], from: '09:00', to: '17:00' }, { days: [3], from: '22:30', to: '06:00' }, { days: [], from: '00:00', to: '00:00' }, { days: [4], from: '10:00', to: '10:00' }, { days: [4], from: 'x', to: '10:00' }];
  return Array.from({ length: 160 }, () => {
    // Thursday 31 December 2026, and the days around it.
    const at = [2026, 12, pick([30, 31]), pick([0, 5, 9, 12, 18, 23]), pick([0, 30, 59])];
    const now = new Date(at[0], at[1] - 1, at[2], at[3], at[4]);
    const computers = Array.from({ length: pick([1, 2, 3, 4]) }, (_, i) => {
      const h = pick(hours);
      const host = pick([true, true, true, false]) ? { model: pick(['m', 'm', 'q', '']), tier: pick(tiers), dedicated: pick([true, false]), paused: pick([true, false, false, false]), ...(h ? { hours: h } : {}) } : null;
      return {
        id: i ? `c${i}` : here, online: i === 0 || pick([true, true, false]), host,
        activity: pick([null, { userActive: false, chatActive: false, strain: [] }, { userActive: false, chatActive: false, strain: [] }, { userActive: true, chatActive: false, strain: [] }, { userActive: true, chatActive: true, strain: [] }, { userActive: false, chatActive: false, strain: ['battery'] }]),
        loaded: pick([null, ['m'], ['m', 'q'], []]),
      };
    });
    const preference = pick<Preference>(['Balanced', 'Dedicated', 'Personal']);
    const rows: FleetRow[] = computers.map((c) => ({ id: c.id, name: c.id, online: c.online, kind: 'pc', host: (c.host ?? undefined) as HostPart | undefined, live: liveOf(c.online, (c.host ?? undefined) as HostPart | undefined, activityOf(c.activity), now) }));
    // A window is still asking when it has no answer; the daemon has asked, and no answer means no work goes there.
    const loaded = Object.fromEntries(computers.map((c) => [c.id, c.loaded ?? []]));
    const { sizes } = layoutAllocation(rows, preference, here, {}, loaded);
    return {
      at, preference, computers,
      live: rows.map((r) => r.live),
      when: rows.map((r) => whenOf({ takes: !r.host?.paused, dedicated: !!r.host?.dedicated, hours: r.host?.hours })),
      sizes: sizes.map(({ size, state, first, can }) => ({ size, state, first, can })),
    };
  });
}

it('works out where work goes as the daemon does for the phones', () => {
  const now = JSON.parse(JSON.stringify(cases()));
  if (process.env.UPDATE_GOLDEN) writeFileSync(FILE, `[\n${now.map((c: unknown) => JSON.stringify(c)).join(',\n')}\n]\n`);
  expect(JSON.parse(readFileSync(FILE, 'utf8'))).toEqual(now);
});
