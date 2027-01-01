import type { ComputerStatus, NekkoApi } from '@nekko-agent/shared';
import { withinHours, type Hours } from '../fleetHours.js';

export const tiers = ['Quick', 'Standard', 'Heavy'] as const;
export type Tier = typeof tiers[number];
export type Preference = 'Balanced' | 'Dedicated' | 'Personal';
/** A computer's part in the fleet. `paused`: it takes no new Fleet work. `hours`: it takes work only then. */
export type Host = { id: string; name: string; model: string; tier: Tier; dedicated: boolean; paused?: boolean; hours?: Hours };
export const here = 'here';
export const writable = (c: ComputerStatus) => c.state === 'online' && c.change && c.read;

/** Why Fleet chose `host`, in one sentence for the "Why?" tooltip. */
export function why(host: Host, effort: Tier, others: Host[]): string {
  const fits = `Free, takes ${host.tier} tasks and has ${host.model} loaded.`;
  const spared = others.filter((h) => h.id !== host.id && tiers.indexOf(h.tier) > tiers.indexOf(host.tier));
  return spared.length && effort !== 'Heavy' ? `${fits} ${spared.map((h) => h.name).join(', ')} stayed free for bigger work.` : fits;
}

export function estimate(text: string): Tier {
  if (text.length > 3000 || /\b(implement|refactor|migrate|architect|debug|codebase|multi-file|build|rewrite the app)\b/i.test(text)) return 'Heavy';
  if (text.length > 300 || /\b(analy[sz]e|compare|plan|review|explain|write|research|code)\b/i.test(text)) return 'Standard';
  return 'Quick';
}

// Preference can outweigh a one-tier mismatch, never eligibility or a two-tier gap.
/** The computers that are first in line for a task: more than one when they are equally good. */
export function leaders(hosts: Host[], effort: Tier, preference: Preference): Host[] {
  const scored = hosts.flatMap((h) => {
    const spare = tiers.indexOf(h.tier) - tiers.indexOf(effort);
    if (spare < 0) return [];
    const role = h.dedicated ? 'Dedicated' : 'Personal';
    return [{ h, score: -10 * spare + (role === preference ? 15 : 0) + (h.dedicated ? 2 : 0) + (h.id === here && effort === 'Quick' ? 3 : 0) }];
  });
  const best = Math.max(...scored.map((s) => s.score));
  return scored.filter((s) => s.score === best).map((s) => s.h);
}

/** One of the leaders, at random, so equals share the work. */
export function choose(hosts: Host[], effort: Tier, preference: Preference): Host | undefined {
  const first = leaders(hosts, effort, preference);
  return first[Math.floor(Math.random() * first.length)];
}

async function bounded<T>(read: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 4000); })]);
  } catch { return null; } finally { clearTimeout(timer); }
}

export async function loaded(api: NekkoApi, id: string): Promise<string[]> {
  const engine = await bounded<{ running: boolean; resident: unknown[] } | null>(id === here ? api.engineStatus() : api.computerEngineStatus(id));
  if (!engine?.running || !Array.isArray(engine.resident)) return [];
  return engine.resident.flatMap((m: unknown) => m && typeof m === 'object' && 'id' in m && typeof m.id === 'string' ? [m.id] : []);
}

async function available(api: NekkoApi, h: Host, effort: Tier) {
  const local = h.id === here;
  const [models, activity] = await Promise.all([
    loaded(api, h.id), bounded(local ? api.fleetActivity?.() ?? Promise.resolve(null) : api.computerRead(h.id, 'activity:state')),
  ]);
  if (!models.includes(h.model) || !activity || typeof activity !== 'object') return false;
  const a = activity as Record<string, unknown>;
  return a.chatActive === false && Array.isArray(a.strain) && !a.strain.length &&
    (a.userActive === false || (local && effort === 'Quick' && a.userActive === true));
}

/** No computer that can handle the prompt is available now: the caller queues it (#5217). */
export class FleetBusy extends Error {
  constructor() { super('No computer that can handle this is available.'); }
}

export async function dispatch(api: NekkoApi, hosts: Host[], text: string, effort: Tier, preference: Preference, current = () => true, expectedProfile?: string) {
  const computers = (await api.listComputers().catch(() => null)) ?? [];
  const eligible = hosts.filter(h => h.model && !h.paused && withinHours(h.hours) && (h.id === here || computers.some(c => c.id === h.id && writable(c))));
  const ready = await Promise.all(eligible.map(h => available(api, h, effort)));
  const free = eligible.filter((_, i) => ready[i]);
  const host = choose(free, effort, preference);
  if (!host || !current()) throw new FleetBusy();
  const local = host.id === here;
  const session = await (local ? api.createSession(undefined, expectedProfile) : api.createSessionOn(host.id, undefined, expectedProfile))
    .catch((error) => {
      if (String(error).includes('fleet-profile-changed')) throw new FleetBusy();
      throw error;
    });
  const providerId = local ? 'nekko-engine' : '@' + host.id + ':nekko-engine';
  if (!current()) {
    await api.deleteSession(session.id, { onlyIfNoComposerDraft: true }).catch(() => {});
    throw new FleetBusy();
  }
  // Never retry a turn: the remote may already have started it.
  try {
    await api.sendChat({ sessionId: session.id, providerId, modelId: host.model, text });
  } catch {
    throw Error('Could not confirm delivery. Check the new chat on ' + host.name + ' before resending.');
  }
  return { sessionId: session.id, host, effort, reason: why(host, effort, free) };
}

/** What a computer is doing now, for the Fleet page; null when it did not answer. */
export type Activity = 'free' | 'person' | 'working' | 'strained';
export async function activityOf(api: NekkoApi, id: string): Promise<Activity | null> { return (await seen(api, id)).activity; }

/** What kind of computer it says it is; older versions don't say. */
export type Form = 'laptop' | 'desktop' | 'server' | 'vm';
const FORMS: readonly unknown[] = ['laptop', 'desktop', 'server', 'vm'];

/** One look at a computer: what it is doing, and what it is. */
export async function seen(api: NekkoApi, id: string): Promise<{ activity: Activity | null; form?: Form }> {
  const a = await bounded(id === here ? api.fleetActivity?.() ?? Promise.resolve(null) : api.computerRead(id, 'activity:state'));
  if (!a || typeof a !== 'object') return { activity: null };
  const r = a as Record<string, unknown>;
  const activity: Activity = r.chatActive === true ? 'working' : Array.isArray(r.strain) && r.strain.length ? 'strained' : r.userActive === true ? 'person' : 'free';
  return FORMS.includes(r.form) ? { activity, form: r.form as Form } : { activity };
}
