import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computerIdOf, fleetLinkIdOf, type AutomationTask, type FleetRunners, type RunnerView, type Workflow } from '@nekko-agent/shared';
import { withinHours } from '../../fleetHours.js';
import { useRunningSessionsSnapshot } from '../../liveRuns.js';
import { useStore } from '../../store.js';
import { msg, tx } from '../../texts.js';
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
/** One thing a computer is doing now. `sessionId`: its chat, when this app can open it. */
export interface Doing { id: string; kind: 'chat' | 'automation' | 'ci'; title: string; detail?: string; sessionId?: string }
export interface Work {
  /** What each computer is doing: chats, automations that are running and CI jobs. */
  now: Record<string, Doing[]>;
  /** Automations each computer will run: held ones first, then the soonest. */
  automations: Record<string, Automation[]>;
}
/** One computer's automations, chat tasks and scheduled tasks together. `chat`: the last run's chat there. */
export interface Automated { next: Automation[]; tasks: { id: string; title: string; chat?: string }[]; running: { id: string; title: string }[] }

type FlowRow = Pick<Workflow, 'id' | 'name' | 'enabled' | 'nextRunAt' | 'waitingSince' | 'lastStatus' | 'chat'>;
/** Scheduled tasks as this computer answers (a snapshot) or as another one does (its list alone). The ones made in chats come with the tasks. */
function flowsOf(v: unknown): FlowRow[] {
  const list = Array.isArray(v) ? v : (v as { workflows?: unknown } | null | undefined)?.workflows;
  return Array.isArray(list) ? (list as FlowRow[]).filter((w) => w && typeof w.id === 'string' && !w.chat) : [];
}

export function automated(tasks: unknown, flows: unknown): Automated {
  const list = (Array.isArray(tasks) ? tasks as AutomationTask[] : []).filter((t) => t && typeof t.id === 'string');
  const scheduled = flowsOf(flows);
  const next: Automation[] = [
    ...list.filter((t) => t.status === 'active'),
    ...scheduled.filter((w) => w.enabled !== false).map((w) => ({ id: 'flow:' + w.id, title: w.name, nextRunAt: w.nextRunAt, waitingSince: w.waitingSince })),
  ].filter((a) => a.nextRunAt || a.waitingSince);
  next.sort((a, b) => Number(!!b.waitingSince) - Number(!!a.waitingSince) || (a.waitingSince ?? a.nextRunAt ?? 0) - (b.waitingSince ?? b.nextRunAt ?? 0));
  return {
    next,
    tasks: list.map((t) => ({ id: t.id, title: t.title, chat: t.lastSessionId })),
    running: scheduled.filter((w) => w.lastStatus === 'running').map((w) => ({ id: 'flow:' + w.id, title: w.name })),
  };
}

/** The CI jobs on this computer, by name. */
export function ciHere(views: RunnerView[]): Doing[] {
  return views.flatMap((v) => v.slots.flatMap((s, i) => s.state === 'running' || s.state === 'draining'
    ? [{ id: `ci:${v.config.id}:${s.vm ?? i}`, kind: 'ci' as const, title: s.job?.job ?? s.jobName ?? tx('Starting a job'), detail: s.job?.repo ? tx('CI job, {repo}', { repo: s.job.repo }) : tx('CI job') }] : []));
}

/** Other computers' CI jobs, by computer. They share how many run, never which (decision 0064). */
export function ciElsewhere(shared: FleetRunners | null | undefined): Record<string, Doing[]> {
  const out: Record<string, Doing[]> = {};
  // A computer shared with two organizations is listed in both.
  for (const c of (shared?.orgs ?? []).flatMap((o) => o.computers)) {
    const n = (c.runners ?? []).reduce((sum, r) => sum + (r.busy || 0), 0);
    if (!c.you && c.online && n > 0) out[fleetLinkIdOf(c.deviceId)] = [{ id: 'ci', kind: 'ci', title: n === 1 ? tx('1 CI job') : tx('{n} CI jobs', { n }) }];
  }
  return out;
}

/** What one computer is doing: a chat an automation started goes by the automation's name. */
export function doing(id: string, chats: { id: string; title: string }[], running: ReadonlySet<string>, auto: Automated | undefined, ci: Doing[] | undefined): Doing[] {
  const out: Doing[] = [], left = new Map(chats.map((c) => [c.id, c.title]));
  for (const t of auto?.tasks ?? []) {
    const chat = t.chat && (id === here ? t.chat : `@${id}:${t.chat}`);
    if (!chat || !running.has(chat)) continue;
    out.push({ id: t.id, kind: 'automation', title: t.title, detail: tx('Automation'), ...(left.has(chat) ? { sessionId: chat } : {}) });
    left.delete(chat);
  }
  for (const r of auto?.running ?? []) out.push({ ...r, kind: 'automation', detail: tx('Automation') });
  for (const [chat, title] of left) out.push({ id: chat, kind: 'chat', title, sessionId: chat });
  return [...out, ...(ci ?? [])];
}

/** The work on the fleet's computers. `ids`: the online ones, joined by commas. */
export function useFleetWork(ids: string): Work {
  const running = useRunningSessionsSnapshot();
  const sessions = useStore((s) => s.sessions);
  const [autos, answer] = useAnswers<Automated>();
  const [mine, setMine] = useState<Doing[]>([]);
  const [others, setOthers] = useState<Record<string, Doing[]>>({});
  const read = (live: () => boolean) => {
    const online = ids.split(',').filter(Boolean);
    for (const id of online) {
      const ask = (own: (() => Promise<unknown>) | undefined, channel: 'tasks:list' | 'workflows:list') =>
        Promise.resolve(id === here ? own?.() : window.nekko.computerRead?.(id, channel)).catch(() => undefined);
      void Promise.all([ask(window.nekko.listTasks, 'tasks:list'), ask(window.nekko.listWorkflows, 'workflows:list')]).then(([tasks, flows]) => {
        // One that can't say keeps its last answer.
        if (live() && Array.isArray(tasks)) answer(id, automated(tasks, flows));
      });
    }
    // Nekko Cloud holds the others' counts: asked only when there is another computer to show them on.
    if (online.some((id) => id !== here)) void window.nekko.fleetRunners?.().then((r) => { if (live()) setOthers(ciElsewhere(r)); }, () => {});
  };
  useEffect(() => { let live = true; read(() => live); return () => { live = false; }; }, [ids]);
  useVisibleInterval(read, 60_000, { deps: [ids] });
  useEffect(() => {
    let live = true;
    const show = (v: RunnerView[]) => { if (live) setMine(ciHere(v)); };
    // A computer that hosts no runner refuses the question.
    void window.nekko.listRunners?.().then(show, () => {});
    const off = window.nekko.onRunnersChanged?.(show);
    return () => { live = false; off?.(); };
  }, []);
  return useMemo(() => {
    const live = new Set(JSON.parse(running) as string[]);
    const chats: Record<string, { id: string; title: string }[]> = {};
    for (const s of sessions) if (live.has(s.id)) (chats[computerIdOf(s.id) ?? here] ??= []).push({ id: s.id, title: s.title });
    const now: Work['now'] = {}, automations: Work['automations'] = {};
    for (const id of ids.split(',').filter(Boolean)) {
      now[id] = doing(id, chats[id] ?? [], live, autos[id], id === here ? mine : others[id]);
      automations[id] = autos[id]?.next ?? [];
    }
    return { now, automations };
  }, [running, sessions, autos, mine, others, ids]);
}
