import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computerIdOf, type AutomationTask } from '@nekko-agent/shared';
import { withinHours } from '../../fleetHours.js';
import { useRunningSessionsSnapshot } from '../../liveRuns.js';
import { useStore } from '../../store.js';
import { msg } from '../../texts.js';
import { here, type Activity, type Host } from '../../views/fleetRouting.js';
import { useVisibleInterval } from '../../visibleInterval.js';
import type { ArtState, Kind } from './fleetArt.js';

/** What a computer is doing for Fleet. `unset`: it has no model chosen, so it takes no work. */
export type Live = 'free' | 'person' | 'working' | 'strained' | 'hours' | 'unset' | 'paused' | 'offline' | 'unknown';
export type HostPart = Omit<Host, 'id' | 'name'>;
export type FleetRow = { id: string; name: string; online: boolean; kind: Kind; live: Live; host?: HostPart };

export const LIVE: Record<Live, string> = {
  free: msg('Free'), person: msg('In use'), working: msg('Working'), strained: msg('Busy'), hours: msg('Outside its hours'),
  unset: msg('Not set up'), paused: msg('Paused'), offline: msg('Offline'), unknown: msg('Checking…'),
};
export const ART: Record<Live, ArtState> = { free: 'free', person: 'free', working: 'working', strained: 'busy', hours: 'paused', unset: 'paused', paused: 'paused', offline: 'off', unknown: 'paused' };

export function liveOf(online: boolean, host: HostPart | undefined, activity: Activity | null | undefined, now = new Date()): Live {
  if (!online) return 'offline';
  if (activity === 'working') return 'working';
  if (!host?.model) return activity === 'person' ? 'person' : 'unset';
  if (host.paused) return 'paused';
  if (!withinHours(host.hours, now)) return 'hours';
  return activity ?? 'unknown';
}

/**
 * Answers by computer id, shown together: each one arrives by itself, and
 * drawing the page for every answer of a large fleet would hold it up.
 */
export function useAnswers<T>(): [Record<string, T>, (id: string, value: T) => void] {
  const [all, setAll] = useState<Record<string, T>>({});
  const held = useRef<Record<string, T>>({}), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const add = useCallback((id: string, value: T) => {
    held.current[id] = value;
    timer.current ??= setTimeout(() => { const got = held.current; held.current = {}; timer.current = undefined; setAll((prev) => ({ ...prev, ...got })); }, 50);
  }, []);
  return [all, add];
}

export type Automation = Pick<AutomationTask, 'id' | 'title' | 'nextRunAt' | 'waitingSince'>;
export interface Work {
  /** Chats running on each computer that this app can see. */
  jobs: Record<string, { id: string; title: string }[]>;
  /** Automations each computer will run: held ones first, then the soonest. */
  automations: Record<string, Automation[]>;
}

export function upcoming(tasks: unknown): Automation[] {
  if (!Array.isArray(tasks)) return [];
  return (tasks as AutomationTask[]).filter((t) => t?.status === 'active' && (t.nextRunAt || t.waitingSince))
    .sort((a, b) => Number(!!b.waitingSince) - Number(!!a.waitingSince) || (a.waitingSince ?? a.nextRunAt ?? 0) - (b.waitingSince ?? b.nextRunAt ?? 0));
}

/** The work on the fleet's computers. `ids`: the online ones, joined by commas. */
export function useFleetWork(ids: string): Work {
  const running = useRunningSessionsSnapshot();
  const sessions = useStore((s) => s.sessions);
  const [automations, answer] = useAnswers<Automation[]>();
  const read = (live: () => boolean) => {
    for (const id of ids.split(',').filter(Boolean)) {
      const asked: Promise<unknown> | undefined = id === here ? window.nekko.listTasks?.() : window.nekko.computerRead?.(id, 'tasks:list');
      // One that can't say keeps its last answer.
      void asked?.then((t) => { if (live() && Array.isArray(t)) answer(id, upcoming(t)); }, () => {});
    }
  };
  useEffect(() => { let live = true; read(() => live); return () => { live = false; }; }, [ids]);
  useVisibleInterval(read, 60_000, { deps: [ids] });
  const jobs = useMemo(() => {
    const out: Work['jobs'] = {};
    for (const id of JSON.parse(running) as string[]) {
      const s = sessions.find((x) => x.id === id);
      if (s) (out[computerIdOf(id) ?? here] ??= []).push({ id, title: s.title });
    }
    return out;
  }, [running, sessions]);
  return { jobs, automations };
}
