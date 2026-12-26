import type { CloudStatus, SessionSummary } from '@nekko-agent/shared';
import { msg } from '../../texts.js';

/**
 * Milestones (#5765): small firsts worth noticing, worked out from what is on
 * this computer and kept here. Nothing is sent, and nothing is taken away: one
 * reached stays reached after its chat or automation is deleted.
 */
export type MilestoneIcon = 'chat' | 'automation' | 'library' | 'fleet' | 'plugin' | 'model' | 'sync' | 'settings' | 'agent' | 'code';

export interface MilestoneFacts {
  sessions: readonly Pick<SessionSummary, 'createdAt'>[];
  automations: number;
  plugins: number;
  skills: number;
  profiles: number;
  phones: number;
  hasFleet: boolean;
  cloud: CloudStatus | null;
  now: number;
}

interface Milestone {
  id: string;
  title: string;
  icon: MilestoneIcon;
  /** How far along, out of `goal`. */
  count: (f: MilestoneFacts) => number;
  goal: number;
  /** When it happened, if the records say; otherwise the day it was noticed. */
  at?: (f: MilestoneFacts) => number | undefined;
  /** Shown while under way: "4 of 10". Left out for a plain first. */
  progress?: boolean;
}

const oldest = (f: MilestoneFacts) => f.sessions.reduce((t, s) => Math.min(t, s.createdAt || t), f.now);
const nth = (n: number) => (f: MilestoneFacts) => f.sessions.map((s) => s.createdAt).sort((a, b) => a - b)[n - 1];
const daysIn = (f: MilestoneFacts) => (f.sessions.length ? Math.floor((f.now - oldest(f)) / 86_400_000) : 0);
const synced = (f: MilestoneFacts) => !!f.cloud?.signedIn && ['idle', 'syncing', 'paused'].includes(f.cloud.sync.phase);

export const MILESTONES: readonly Milestone[] = [
  { id: 'chat', title: msg('First chat'), icon: 'chat', goal: 1, count: (f) => f.sessions.length, at: nth(1) },
  { id: 'automation', title: msg('First automation'), icon: 'automation', goal: 1, count: (f) => f.automations },
  { id: 'plugin', title: msg('First plugin'), icon: 'plugin', goal: 1, count: (f) => f.plugins },
  { id: 'skill', title: msg('First skill'), icon: 'agent', goal: 1, count: (f) => f.skills },
  { id: 'chats-50', title: msg('50 chats'), icon: 'chat', goal: 50, count: (f) => f.sessions.length, at: nth(50), progress: true },
  { id: 'month', title: msg('A month in'), icon: 'library', goal: 30, count: daysIn, at: (f) => oldest(f) + 30 * 86_400_000, progress: true },
  { id: 'sync', title: msg('Synced'), icon: 'sync', goal: 1, count: (f) => (synced(f) ? 1 : 0) },
  { id: 'devices', title: msg('Two devices'), icon: 'model', goal: 2, count: (f) => (synced(f) ? f.cloud!.sync.devices.filter((d) => d.trusted && !d.revoked).length : 0), progress: true },
  { id: 'phone', title: msg('Phone paired'), icon: 'settings', goal: 1, count: (f) => f.phones },
  { id: 'fleet', title: msg('First fleet'), icon: 'fleet', goal: 1, count: (f) => (f.hasFleet ? 1 : 0) },
  { id: 'profile', title: msg('Second profile'), icon: 'code', goal: 2, count: (f) => f.profiles },
  { id: 'chats-500', title: msg('500 chats'), icon: 'chat', goal: 500, count: (f) => f.sessions.length, at: nth(500), progress: true },
];

export type Earned = Record<string, number>;
const KEY = 'nekko.milestones';
const HIDDEN_KEY = 'nekko.milestonesHidden';

export function readEarned(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): Earned {
  try {
    const v: unknown = JSON.parse(storage?.getItem(KEY) ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, number] => typeof e[1] === 'number'));
  } catch { return {}; }
}

/** What is reached now, on top of what already was. The same object back when nothing is new. */
export function earn(before: Earned, facts: MilestoneFacts): Earned {
  const fresh = MILESTONES.filter((m) => !(m.id in before) && m.count(facts) >= m.goal);
  if (!fresh.length) return before;
  return { ...before, ...Object.fromEntries(fresh.map((m) => [m.id, m.at?.(facts) ?? facts.now])) };
}

export function saveEarned(earned: Earned, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(KEY, JSON.stringify(earned)); } catch { /* storage blocked: worked out again next time */ }
}

export const milestonesHidden = (): boolean => { try { return localStorage.getItem(HIDDEN_KEY) === '1'; } catch { return false; } };
export const hideMilestones = (hidden: boolean): void => { try { localStorage.setItem(HIDDEN_KEY, hidden ? '1' : '0'); } catch { /* shown again next time */ } };

/** Reached ones first, oldest first; then the rest, the closest to done first. */
export function milestoneRows(earned: Earned, facts: MilestoneFacts) {
  return MILESTONES.map((m) => ({ ...m, earnedAt: earned[m.id] as number | undefined, done: Math.min(m.count(facts), m.goal) }))
    .sort((a, b) => (a.earnedAt ?? Infinity) - (b.earnedAt ?? Infinity) || b.done / b.goal - a.done / a.goal || 0);
}
