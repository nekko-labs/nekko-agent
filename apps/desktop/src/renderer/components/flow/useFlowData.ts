import { useEffect, useMemo, useRef, useState } from 'react';
import { computerIdOf, fleetLinkIdOf, type FleetComputerView, type RunnerView, type WorkflowsSnapshot } from '@nekko-agent/shared';
import { useFleet } from '../../fleet.js';
import { useRunningSessionsSnapshot } from '../../liveRuns.js';
import { useStore } from '../../store.js';
import { tx } from '../../texts.js';
import { here, writable } from '../../views/fleetRouting.js';
import { useVisibleInterval } from '../../visibleInterval.js';
import { kindOf, type ArtState, type Kind } from '../fleet/fleetArt.js';
import { useAnswers } from '../fleet/fleetRows.js';
import { useAutomationTasks } from '../automationTasks.js';
import { pendingRead, readWorkflows, readRunners } from './flowReads.js';
import { appOf, itemsOf, runnerLine, YOU, type FlowComputer, type FlowItem, type FlowPerson, type FlowState } from './flowModel.js';

/** An organization's computer that is not one of this account's own: someone else's, seen through Fleet. */
type Shared = Pick<FleetComputerView, 'deviceId' | 'name' | 'os' | 'online' | 'you' | 'runners' | 'ownerEmail'>;
/** How Fleet draws one of your own computers now (`FleetView`). */
export interface Looks { kind: Kind; art: ArtState; note?: string }

const RUNNER: Record<string, FlowState> = { off: 'off', waiting: 'waiting', ready: 'ready', running: 'running', draining: 'running', cleaning: 'ready', error: 'needs' };
const runnerItem = (at: { computer: string; person: string }, r: { id: string; label: string; state: string; busy: number; app?: string; remote: boolean }): FlowItem => {
  const app = appOf(r.app), state = RUNNER[r.state] ?? 'ready';
  return {
    key: `${at.computer}/ci:${r.id}`, id: r.id, runner: true, kind: 'ci', title: r.label || tx('CI runner'), ...at, state, apps: app ? [app] : [],
    note: r.busy === 1 ? tx('1 CI job') : r.busy > 1 ? tx('{n} CI jobs', { n: r.busy }) : state === 'off' ? tx('Off') : state === 'needs' ? tx('Stopped') : tx('Waits for a job'),
    next: tx('When a job is queued'), ...(r.remote ? { remote: true } : {}),
    stops: [{ key: 't:job', role: 'start', name: tx('When a job is queued'), app }, { key: 's:run', role: 'command', name: tx('Runs the job in a clean machine') }],
  };
};

/** Only GitHub can be connected from the app; a GitLab runner, set up elsewhere, shows by its jobs. */
const codeHost = (v: RunnerView) => (v.slots.some((s) => s.job?.url?.includes('gitlab')) ? 'gitlab' : 'github');

/** "ren" for ren@example.com, unless two people here share it. */
function peopleOf(emails: string[]): FlowPerson[] {
  const short = (e: string) => e.split('@')[0] || e;
  return emails.map((e) => {
    const s = short(e), twin = emails.some((o) => o !== e && short(o) === s);
    return { id: e, name: twin ? e : s.charAt(0).toUpperCase() + s.slice(1), title: e };
  });
}

const NONE: Shared[] = [];
const readTeam = pendingRead(teamComputers);
const readComputer = pendingRead(async (id) => {
  const ask = (channel: 'tasks:list' | 'workflows:list', args?: unknown[]) => Promise.resolve(window.nekko.computerRead?.(id, channel, args)).catch(() => undefined);
  return Promise.all([ask('workflows:list', [{ includeChats: true }]), ask('tasks:list')]);
});

/** Everything on the map: this computer read live, the others asked each minute, the team's as Fleet lists them. */
export function useFlowData(looks?: Record<string, Looks>, snapshot?: WorkflowsSnapshot | null): { people: FlowPerson[]; computers: FlowComputer[]; items: FlowItem[]; ready: boolean; gone: (key: string) => boolean } {
  const others = useStore((s) => s.computers), hereIcon = useStore((s) => s.settings?.machineIcon), sessions = useStore((s) => s.sessions), team = useStore((s) => s.hasFleet);
  const forms = useFleet((f) => f.forms);
  const running = useRunningSessionsSnapshot();
  const tasks = useAutomationTasks();
  // Automations already has a live snapshot for editing. Fleet needs its own.
  const [ownSnapshot, setMine] = useState<WorkflowsSnapshot | null>(null);
  const standalone = snapshot === undefined;
  const mine = standalone ? ownSnapshot : snapshot;
  const [runners, setRunners] = useState<RunnerView[]>([]);
  const [shares, setTeam] = useState<Shared[] | null>(null), shared = shares ?? NONE;
  const [lists, answer] = useAnswers<{ flows: unknown; tasks: unknown }>();
  // The same answer again must not lay the whole map out again.
  const said = useRef(new Map<string, string>());
  const news = (id: string, v: unknown) => { const s = JSON.stringify(v); if (said.current.get(id) === s) return false; said.current.set(id, s); return true; };
  const ids = others.filter(writable).map((c) => c.id).join(',');

  useEffect(() => {
    if (!standalone) return;
    let initial = true;
    const show = (s: WorkflowsSnapshot) => { if (initial) setMine(s); };
    void readWorkflows().then(show, () => show({ workflows: [], runs: [] }));
    const off = window.nekko.onWorkflowsUpdated((s) => { initial = false; setMine(s); });
    return () => { initial = false; off(); };
  }, [standalone]);

  useEffect(() => {
    let initial = true;
    void readRunners().then((v) => { if (initial) setRunners(v); }, () => {});
    const off = window.nekko.onRunnersChanged?.((v) => { initial = false; setRunners(v); });
    return () => { initial = false; off?.(); };
  }, []);

  const read = (live: () => boolean) => {
    for (const id of ids.split(',').filter(Boolean)) {
      void readComputer(id).then(([flows, list]) => {
        // One that can't say keeps its last answer.
        if (live() && (Array.isArray(flows) || Array.isArray(list)) && news(id, [flows, list])) answer(id, { flows, tasks: list });
      });
    }
    if (team) void readTeam().then((c) => { if (live() && c && news('', c)) setTeam(c); });
  };
  useVisibleInterval(read, 60_000, { immediate: true, deps: [ids, team] });

  return useMemo(() => {
    const live = new Set(JSON.parse(running) as string[]);
    const pool = [{ id: here, name: tx('This computer'), online: true, icon: hereIcon }, ...others.map((c) => ({ id: c.id, name: c.name, online: writable(c), icon: c.icon }))];
    const own = new Set(pool.map((p) => p.id));
    const theirs = shared.filter((c) => !c.you && !own.has(fleetLinkIdOf(c.deviceId)) && c.ownerEmail);
    const items: FlowItem[] = [];
    for (const p of pool) {
      const at = { computer: p.id, person: YOU, remote: p.id !== here };
      const found = at.remote ? itemsOf(at, lists[p.id]?.flows, [], lists[p.id]?.tasks) : itemsOf(at, mine?.workflows, mine?.runs ?? [], tasks);
      items.push(...found);
      if (!at.remote) items.push(...runners.map((v) => {
        const app = codeHost(v);
        return { ...runnerItem({ computer: here, person: YOU }, { id: v.config.id, label: v.config.label, state: v.state, busy: v.slots.filter((s) => s.state === 'running' || s.state === 'draining').length, app, remote: false }), ...runnerLine(v, appOf(app)), next: undefined, ci: v };
      }));
      // A chat an automation is running in is that automation, not another agent.
      const theirChats = new Set(found.filter((i) => i.state === 'running').flatMap((i) => [i.sessionId, i.run?.steps.filter((s) => s.sessionId).at(-1)?.sessionId]));
      for (const s of sessions) {
        if (!live.has(s.id) || (computerIdOf(s.id) ?? here) !== p.id || theirChats.has(s.id)) continue;
        items.push({ key: `${p.id}/chat:${s.id}`, id: s.id, kind: 'agent', title: s.title || tx('New chat'), computer: p.id, person: YOU, state: 'running', note: tx('Running'), stops: [], apps: [], sessionId: s.id });
      }
    }
    for (const c of shared) {
      const id = fleetLinkIdOf(c.deviceId), at = own.has(id) ? { computer: id, person: YOU } : theirs.includes(c) ? { computer: id, person: c.ownerEmail! } : null;
      if (at && !c.you) items.push(...(c.runners ?? []).map((r, i) => runnerItem(at, { id: `${i}:${r.label}`, label: r.label, state: r.state, busy: r.busy, remote: true })));
    }
    const works = new Set(items.filter((i) => i.state === 'running').map((i) => i.computer));
    const computers: FlowComputer[] = [
      ...pool.map((p): FlowComputer => ({ id: p.id, name: p.name, person: YOU, ...(looks?.[p.id] ?? { kind: kindOf(forms[p.id], p.icon), art: !p.online ? 'off' : works.has(p.id) ? 'working' : 'free', ...(p.online ? {} : { note: tx('Offline') }) }) })),
      ...theirs.map((c): FlowComputer => { const id = fleetLinkIdOf(c.deviceId); return { id, name: c.name, person: c.ownerEmail!, kind: kindOf(undefined, undefined), art: !c.online ? 'off' : works.has(id) ? 'working' : 'free', ...(c.online ? {} : { note: tx('Offline') }) }; }),
    ];
    const people = [{ id: YOU, name: tx('You') }, ...peopleOf([...new Set(theirs.map((c) => c.ownerEmail!))].sort())];
    // Not on the map, and not only because its computer has yet to answer.
    const gone = (key: string) => {
      if (items.some((i) => i.key === key)) return false;
      const at = computers.find((c) => key.startsWith(`${c.id}/`))?.id;
      return at === here ? !!mine : at ? !!lists[at] || !!shares : !team || !!shares;
    };
    return { people, computers, items, ready: !!mine, gone };
  }, [running, others, hereIcon, sessions, forms, tasks, mine, runners, shares, team, lists, looks]);
}

/** The computers shared with your organizations, each once. Undefined when Nekko Cloud can't say. */
async function teamComputers(): Promise<Shared[] | undefined> {
  try {
    const { orgs } = await window.nekko.orgList();
    const all = await Promise.all(orgs.filter((o) => o.hasKey).map((o) => window.nekko.fleetList(o.id).then((f) => f.computers, () => [])));
    return [...new Map(all.flat().map((c) => [c.deviceId, c])).values()];
  } catch { return undefined; }
}
