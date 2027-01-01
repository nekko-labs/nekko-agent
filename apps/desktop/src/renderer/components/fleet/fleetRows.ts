import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computerIdOf, fleetLinkIdOf, type FleetRunners, type RunnerView, type Workflow } from '@nekko-agent/shared';
import { withinHours } from '../../fleetHours.js';
import { useRunningSessionsSnapshot } from '../../liveRuns.js';
import { msg, tx } from '../../texts.js';
import { here, type Activity, type Host, type Tier } from '../../views/fleetRouting.js';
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

export const liveWord = (live: Live) => tx(LIVE[live]);
export const nameOf = (r: { id: string; name: string }) => r.id === here ? tx('This computer') : r.name;
const taskWord = (t: Tier) => ({ Quick: tx('Quick tasks, with {model}'), Standard: tx('Everyday tasks, with {model}'), Heavy: tx('Heavy tasks, with {model}') })[t];
/** What a computer does for the fleet, in one line. */
export const partLine = (h?: HostPart) => h?.model ? taskWord(h.tier).replace('{model}', h.model) : tx('Not set up');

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

/** Scheduled tasks as this computer answers (a snapshot) or as another one does (its list alone). */
export function runsTask(v: unknown): boolean {
  const list = Array.isArray(v) ? v : (v as { workflows?: unknown } | null | undefined)?.workflows;
  return Array.isArray(list) && (list as Workflow[]).some((w) => w?.lastStatus === 'running');
}

const runsJob = (views: RunnerView[]) => views.some((v) => v.slots.some((s) => s.state === 'running' || s.state === 'draining'));

/** Other computers that run CI jobs. They share how many run, never which (decision 0064). */
export function ciElsewhere(shared: FleetRunners | null | undefined): string[] {
  return (shared?.orgs ?? []).flatMap((o) => o.computers)
    .filter((c) => !c.you && c.online && (c.runners ?? []).some((r) => r.busy > 0)).map((c) => fleetLinkIdOf(c.deviceId));
}

/** The computers at work now: on a chat, a scheduled task or a CI job. `ids`: the online ones, joined by commas. */
export function useFleetBusy(ids: string): ReadonlySet<string> {
  const running = useRunningSessionsSnapshot();
  const [tasks, answer] = useAnswers<boolean>();
  const [mine, setMine] = useState(false);
  const [others, setOthers] = useState<string[]>([]);
  const read = (live: () => boolean) => {
    const online = ids.split(',').filter(Boolean);
    for (const id of online) {
      // One that can't say keeps its last answer.
      void Promise.resolve(id === here ? window.nekko.listWorkflows?.() : window.nekko.computerRead?.(id, 'workflows:list'))
        .then((flows) => { if (live() && flows) answer(id, runsTask(flows)); }, () => {});
    }
    // Nekko Cloud holds the others' counts: asked only when there is another computer to show them on.
    if (online.some((id) => id !== here)) void window.nekko.fleetRunners?.().then((r) => { if (live()) setOthers(ciElsewhere(r)); }, () => {});
  };
  useEffect(() => { let live = true; read(() => live); return () => { live = false; }; }, [ids]);
  useVisibleInterval(read, 60_000, { deps: [ids] });
  useEffect(() => {
    let live = true;
    const show = (v: RunnerView[]) => { if (live) setMine(runsJob(v)); };
    // A computer that hosts no runner refuses the question.
    void window.nekko.listRunners?.().then(show, () => {});
    const off = window.nekko.onRunnersChanged?.(show);
    return () => { live = false; off?.(); };
  }, []);
  return useMemo(() => new Set([
    ...(JSON.parse(running) as string[]).map((id) => computerIdOf(id) ?? here),
    ...Object.keys(tasks).filter((id) => tasks[id]),
    ...(mine ? [here] : []), ...others,
  ]), [running, tasks, mine, others]);
}
