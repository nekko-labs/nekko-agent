import {
  automationShape, CONNECTOR_CATALOG, editedStep, findWorkflowAction, replacedByStart, runOutcome, triggerLabel,
  scopeName, type AutomationProposal, type AutomationTask, type ConnectorKind, type RunnerView, type Workflow, type WorkflowRun, type WorkflowStep, type WorkflowTrigger,
} from '@nekko-agent/shared';
import { startWords } from '../../automationProposal.js';
import { msg, tx } from '../../texts.js';
import type { ArtState, Kind } from '../fleet/fleetArt.js';

/*
 * What the flow map shows (spec/automation/flow-map.md): people, their
 * computers, what runs there and the apps it uses, as plain data. Nothing here
 * draws or reads the network, so all of it is tested without a window.
 */

export type FlowPage = 'fleet' | 'automations';
export type FlowKind = 'scheduled' | 'event' | 'hand' | 'ci' | 'builtin' | 'agent';
export type FlowState = 'needs' | 'running' | 'waiting' | 'off' | 'ready';
export type StopRole = 'start' | 'agent' | 'app' | 'ask' | 'command' | 'automation' | 'machine' | 'removed';

export const KINDS: Record<FlowKind, string> = {
  scheduled: msg('Scheduled'), event: msg('On an event'), hand: msg('You start it'), ci: msg('CI'), builtin: msg('Built in'), agent: msg('Agents'),
};
export const STATES: Record<FlowState, string> = {
  needs: msg('Needs you'), running: msg('Running'), waiting: msg('Waiting'), off: msg('Off'), ready: msg('Ready'),
};
export const ROLES: Record<StopRole, string> = {
  start: msg('Starts it'), agent: msg('Agent'), app: msg('App'), ask: msg('Asks you'), command: msg('Command'), automation: msg('Automation'), machine: msg('Virtual machine'), removed: msg('Removed step'),
};

export interface FlowPerson { id: string; name: string; title?: string }
export interface FlowComputer { id: string; name: string; person: string; kind: Kind; art: ArtState; note?: string }

/** One stop on an automation's line. */
export interface Stop {
  key: string;
  role: StopRole;
  name: string;
  note?: string;
  app?: ConnectorKind;
  stepId?: string;
  /** How the last run left it. */
  did?: 'running' | 'done' | 'failed' | 'asks';
  /** What a change being looked at does to it. */
  change?: 'new' | 'changed' | 'removed';
  was?: string;
}

export interface FlowItem {
  key: string;
  id: string;
  kind: FlowKind;
  title: string;
  computer: string;
  person: string;
  state: FlowState;
  /** How the last run went, or what it is doing, in a few words. */
  note: string;
  /** What starts it next. */
  next?: string;
  stops: Stop[];
  apps: ConnectorKind[];
  /** Its chat, when it can be opened here. */
  sessionId?: string;
  /** Saved on this computer: everything about it can be shown and changed. */
  workflow?: Workflow;
  run?: WorkflowRun;
  /** Every run kept of it, newest first. */
  runs?: readonly WorkflowRun[];
  task?: AutomationTask;
  /** On another computer: only what it is made of is known here. */
  remote?: boolean;
  runner?: boolean;
  /** This computer's own CI runner, and the repositories it listens to. */
  ci?: RunnerView;
  repos?: string[];
}

export const YOU = 'you';

const LABELS = new Map(CONNECTOR_CATALOG.map((c) => [c.kind as string, c.label]));
export const appName = (kind: string) => LABELS.get(kind) ?? kind;
/** A known app by its id; GitHub Enterprise and GitHub are one app to a person. */
export const appOf = (id: string | undefined): ConnectorKind | undefined => (id && LABELS.has(id) ? (id === 'ghe' ? 'github' : id) as ConnectorKind : undefined);
const CODE = new Set(['github', 'gitlab', 'bitbucket']);

export function ago(at: number, now = Date.now()): string {
  const delta = at - now, abs = Math.abs(delta), mins = Math.round(abs / 60_000);
  if (mins < 1) return tx('just now');
  const time = mins < 60 ? tx('{n}m', { n: mins }) : abs < 86_400_000 ? tx('{n}h', { n: Math.round(mins / 60) }) : tx('{n}d', { n: Math.round(mins / 1440) });
  return delta > 0 ? tx('in {time}', { time }) : tx('{time} ago', { time });
}
/** "Mon 09:00", or the date when it is further off than a week. */
export function clock(at: number, now = Date.now()): string {
  const d = new Date(at), near = Math.abs(at - now) < 6 * 86_400_000, today = d.toDateString() === new Date(now).toDateString();
  return d.toLocaleString([], today ? { hour: 'numeric', minute: '2-digit' } : near ? { weekday: 'short', hour: 'numeric', minute: '2-digit' } : { day: 'numeric', month: 'short' });
}

export const startApp = (t: WorkflowTrigger) => appOf(t.kind === 'connector' ? t.connector : t.kind === 'git' ? t.provider : t.kind === 'slack' ? 'slack' : undefined);
function startStop(t: WorkflowTrigger): Stop {
  const app = startApp(t), words = startWords(t);
  // Its label is the event's own id ("Gmail · message"), which says less than the app does.
  const name = t.kind === 'manual' ? tx('When you start it') : t.kind === 'connector' && app && words === triggerLabel(t) ? tx('Something new in {app}', { app: appName(app) }) : words;
  return { key: `t:${t.id}`, role: 'start', app, name };
}

const ROLE: Record<WorkflowStep['kind'], StopRole> = { prompt: 'agent', skill: 'agent', workflow: 'automation', shell: 'command', action: 'app', approve: 'ask' };
export function stepStop(step: WorkflowStep): Stop {
  const action = step.kind === 'action' ? findWorkflowAction(step.run) : undefined;
  const role = ROLE[step.kind] ?? 'agent', name = step.name || action?.label || tx(ROLES[role]);
  return { key: `s:${step.id}`, stepId: step.id, role, app: step.kind === 'action' ? appOf(action?.connector ?? step.run.split('.')[0]) : undefined, name, ...(action && action.label !== name ? { note: action.label } : {}) };
}

/** A saved automation as stops, with how its last run left each one. */
export function stopsOf(wf: Pick<Workflow, 'triggers' | 'steps'>, run?: WorkflowRun): Stop[] {
  const starts = wf.triggers.filter((t) => t.enabled !== false).map(startStop);
  const failed = run?.status === 'failure' ? runOutcome(run, wf.steps).failed?.stepId : undefined;
  const live = run?.status === 'running' || run?.status === 'waiting';
  return [
    ...(starts.length ? starts : [{ key: 't:hand', role: 'start' as const, name: tx('When you start it') }]),
    ...wf.steps.map((s) => {
      const stop = stepStop(s), last = run?.steps.filter((r) => r.stepId === s.id).at(-1);
      const did: Stop['did'] = run?.status === 'waiting' && run.approval?.stepId === s.id ? 'asks' : failed === s.id ? 'failed'
        : live && last?.status === 'running' ? 'running' : live && last?.status === 'success' ? 'done' : undefined;
      return did ? { ...stop, did } : stop;
    }),
  ];
}

/** Keep a stop for every step recorded in History, even if its definition is gone. */
export function historyStops(wf: Workflow, run: WorkflowRun): Stop[] {
  const stops = stopsOf(wf, run);
  const seen = new Set(wf.steps.map((s) => s.id));
  for (const { stepId } of run.steps) {
    if (seen.has(stepId)) continue;
    seen.add(stepId);
    stops.push({ key: `s:${stepId}`, stepId, role: 'removed', name: stepId });
  }
  return stops;
}

const SHAPE_STARTS: Record<string, string> = {
  schedule: msg('On a schedule'), manual: msg('When you start it'), cli: msg('From a terminal'), slack: msg('A message arrives'),
  git: msg('Something changes in the code'), connector: msg('Something changes in the app'), webhook: msg('Another service calls'),
};
const SHAPE_STEPS: Record<string, string> = {
  prompt: msg('An agent works on it'), skill: msg('An agent uses a skill'), workflow: msg('Runs another automation'), shell: msg('Runs a command'),
  action: msg('Does something in an app'), approve: msg('Waits for a yes'),
};

/** Another computer's automation from the fixed words it shares (`automationShape`). Words this build does not know are left out. */
export function stopsOfShape(shape: unknown): Stop[] {
  return (Array.isArray(shape) ? shape : []).flatMap((word, i): Stop[] => {
    if (typeof word !== 'string') return [];
    const [a, b, c] = word.split(':');
    if (a === 'start') return Object.hasOwn(SHAPE_STARTS, b ?? '') ? [{ key: `r:${i}`, role: 'start', app: b === 'slack' ? 'slack' : appOf(c), name: b === 'connector' && appOf(c) ? tx('Something new in {app}', { app: appName(appOf(c)!) }) : tx(SHAPE_STARTS[b]) }] : [];
    return Object.hasOwn(SHAPE_STEPS, a) ? [{ key: `r:${i}`, role: ROLE[a as WorkflowStep['kind']], app: appOf(b), name: a === 'action' && appOf(b) ? tx('Does something in {app}', { app: appName(appOf(b)!) }) : tx(SHAPE_STEPS[a]) }] : [];
  });
}

export const appsOf = (stops: readonly Stop[]): ConnectorKind[] => [...new Set(stops.flatMap((s) => (s.app && s.change !== 'removed' ? [s.app] : [])))];

function kindOfStops(starts: { kind: string; app?: string }[]): FlowKind {
  if (starts.some((s) => s.app && CODE.has(s.app))) return 'ci';
  if (starts.some((s) => s.kind === 'schedule')) return 'scheduled';
  return starts.some((s) => s.kind !== 'manual' && s.kind !== 'cli') ? 'event' : 'hand';
}

/** What another computer lists about an automation (`phoneWorkflowsView`), or a saved one. */
export type ListedWorkflow = Pick<Workflow, 'id' | 'name' | 'enabled' | 'lastRunAt' | 'lastStatus' | 'nextRunAt' | 'waitingSince'>
  & Partial<Pick<Workflow, 'steps' | 'triggers' | 'needs' | 'autoPaused' | 'ended' | 'chat'>> & { shape?: unknown };

export function stateOf(wf: ListedWorkflow, runs: readonly WorkflowRun[], now = Date.now()): { state: FlowState; note: string; run?: WorkflowRun } {
  const live = runs.find((r) => r.status === 'running'), asks = runs.find((r) => r.status === 'waiting'), last = live ?? asks ?? runs.find((r) => r.status !== 'queued');
  const ran = wf.lastRunAt ? tx('Ran {when}', { when: ago(wf.lastRunAt, now) }) : tx('Not run yet');
  if (live || (!runs.length && wf.lastStatus === 'running')) return { state: 'running', note: live ? tx('Started {when}', { when: ago(live.startedAt, now) }) : tx('Running'), run: live };
  if (asks || (!runs.length && wf.lastStatus === 'waiting')) return { state: 'needs', note: tx('Waits for your yes'), run: asks };
  if (wf.autoPaused && !wf.enabled) return { state: 'needs', note: tx('Paused itself {when}', { when: ago(wf.autoPaused.at, now) }), run: last };
  if (!wf.enabled) return { state: 'off', note: wf.ended === 'done' ? tx('Done') : tx('Off'), run: last };
  if (wf.needs?.length) return { state: 'needs', note: tx('Needs {name}', { name: wf.needs.map((n) => (n.kind === 'model' ? tx('A model') : n.label)).join(', ') }), run: last };
  if (wf.lastStatus === 'failure' && !['network', 'interrupted', 'busy'].includes(last?.reason?.kind ?? '')) {
    return { state: 'needs', note: wf.lastRunAt ? tx('Stopped {when}', { when: ago(wf.lastRunAt, now) }) : tx('Stopped'), run: last };
  }
  if (wf.waitingSince) return { state: 'waiting', note: tx('Waits until you step away'), run: last };
  return { state: 'ready', note: ran, run: last };
}

export function itemOfWorkflow(wf: ListedWorkflow, at: { computer: string; person: string; remote: boolean }, runs: readonly WorkflowRun[], now = Date.now()): FlowItem {
  const { state, note, run } = stateOf(wf, runs, now);
  const saved = !at.remote && wf.steps && wf.triggers ? wf as Workflow : undefined;
  const stops = saved ? stopsOf(saved, run) : stopsOfShape(wf.shape);
  const shape = saved ? automationShape(saved) : Array.isArray(wf.shape) ? wf.shape.filter((w): w is string => typeof w === 'string') : [];
  const starts = shape.filter((w) => w.startsWith('start:')).map((w) => ({ kind: w.split(':')[1], app: w.split(':')[2] }));
  const first = stops.find((s) => s.role === 'start');
  const next = !wf.enabled ? undefined : wf.nextRunAt ? tx('Next {when}', { when: clock(wf.nextRunAt, now) }) : starts.some((s) => s.kind !== 'manual') ? first?.name : undefined;
  return {
    // A list that says nothing of its starts, from an older computer: a time to run at is a schedule.
    key: `${at.computer}/${wf.id}`, id: wf.id, title: wf.name, kind: starts.length ? kindOfStops(starts) : wf.nextRunAt || wf.waitingSince ? 'scheduled' : 'hand',
    computer: at.computer, person: at.person, state, note, next, stops, apps: appsOf(stops), run,
    ...(saved ? { workflow: saved, runs } : {}), ...(at.remote ? { remote: true } : {}), ...(wf.chat?.sessionId && !at.remote ? { sessionId: wf.chat.sessionId } : {}),
  };
}

/** What the app set up for the person, and chat tasks from a computer that still lists them apart. */
export function itemOfTask(t: AutomationTask, at: { computer: string; person: string; remote: boolean }, now = Date.now()): FlowItem {
  const running = t.status === 'active' && t.nextRunAt == null && t.lastRunAt != null;
  const state: FlowState = t.status === 'error' ? 'needs' : t.status === 'paused' || t.status === 'done' ? 'off' : running ? 'running' : t.waitingSince ? 'waiting' : 'ready';
  const note = state === 'running' ? tx('Running') : t.lastRunAt ? (state === 'needs' ? tx('Stopped {when}', { when: ago(t.lastRunAt, now) }) : tx('Ran {when}', { when: ago(t.lastRunAt, now) })) : tx('Not run yet');
  return {
    key: `${at.computer}/${t.id}`, id: t.id, title: t.title, kind: t.system ? 'builtin' : 'scheduled', computer: at.computer, person: at.person, state, note,
    next: t.status === 'active' && t.nextRunAt ? tx('Next {when}', { when: clock(t.nextRunAt, now) }) : undefined,
    stops: [{ key: 't:time', role: 'start', name: tx('On a schedule') }, { key: 's:agent', role: 'agent', name: tx('An agent works on it') }], apps: [],
    ...(at.remote ? { remote: true } : { task: t, ...(t.lastSessionId ? { sessionId: t.lastSessionId } : {}) }),
  };
}

/** One computer's automations: the list, then the tasks it does not have in it. */
export function itemsOf(at: { computer: string; person: string; remote: boolean }, workflows: unknown, runs: readonly WorkflowRun[], tasks: unknown, now = Date.now()): FlowItem[] {
  const flows = (Array.isArray(workflows) ? workflows as ListedWorkflow[] : []).filter((w) => w && typeof w.id === 'string' && typeof w.name === 'string');
  const byFlow = new Map<string, WorkflowRun[]>();
  for (const r of runs) byFlow.set(r.workflowId, [...(byFlow.get(r.workflowId) ?? []), r]);
  const known = new Set(flows.map((w) => w.id));
  const rest = (Array.isArray(tasks) ? tasks as AutomationTask[] : []).filter((t) => t && typeof t.id === 'string' && typeof t.title === 'string' && !known.has(t.id));
  return [...flows.map((w) => itemOfWorkflow(w, at, byFlow.get(w.id) ?? [], now)), ...rest.map((t) => itemOfTask(t, at, now))];
}

/** A CI runner from its label to what it is for: the repositories it listens to and what it does with each job. */
export function runnerLine(v: RunnerView, app: ConnectorKind | undefined): { title: string; repos: string[]; stops: Stop[] } {
  const scope = scopeName(v.config.scope), repos = v.repos.length ? v.repos : [scope], one = repos.length === 1 ? repos[0] : undefined;
  const busy = v.slots.some((s) => s.state === 'running' || s.state === 'draining');
  return {
    title: tx('CI jobs for {name}', { name: one ?? scope }), repos,
    stops: [
      { key: 't:job', role: 'start', app, name: one ? tx('A job is queued in {repo}', { repo: one }) : tx('A job is queued in one of {n} repositories', { n: repos.length }) },
      { key: 's:vm', role: 'machine', name: tx('Start a clean machine') },
      { key: 's:run', role: 'command', name: tx('Run the job in it'), ...(busy ? { did: 'running' as const } : {}) },
      { key: 's:clean', role: 'machine', name: tx('Delete the machine') },
    ],
  };
}

/** The stops with a proposed change laid over them. A new automation's stops are all new. */
export function stopsWith(proposal: AutomationProposal, saved?: Pick<Workflow, 'triggers' | 'steps'>): Stop[] {
  if (proposal.kind === 'new') return stopsOf({ triggers: proposal.draft.triggers ?? [], steps: proposal.draft.steps ?? [] }).map((s) => ({ ...s, change: 'new' }));
  if (!saved) return [];
  const { triggers, steps } = proposal.patch, now = stopsOf(saved);
  let starts = now.filter((s) => s.role === 'start');
  if (triggers) {
    const gone = saved.triggers.filter((t) => t.enabled !== false && replacedByStart(t));
    const kept = saved.triggers.filter((t) => t.enabled !== false && !replacedByStart(t)).map(startStop);
    const was = gone.map((t) => startStop(t).name).join(', ');
    starts = [...kept, ...triggers.map((t, i): Stop => ({ ...startStop(t), change: was ? 'changed' : 'new', ...(was && i === 0 ? { was } : {}) }))];
  }
  if (!steps) return [...starts, ...now.filter((s) => s.role !== 'start')];
  const kept = new Set(steps.flatMap((e) => ('keep' in e ? [e.keep] : [])));
  const next = steps.flatMap((e): Stop[] => {
    const step = editedStep(saved.steps, e);
    if (!step) return [];
    if ('add' in e) return [{ ...stepStop(step), change: 'new' }];
    if (!Object.keys(e.set ?? {}).length && !e.unset?.length) return [stepStop(step)];
    const old = saved.steps.find((s) => s.id === e.keep);
    return [{ ...stepStop(step), change: 'changed', ...(old && old.name !== step.name ? { was: old.name } : {}) }];
  });
  return [...starts, ...next, ...saved.steps.filter((s) => !kept.has(s.id)).map((s): Stop => ({ ...stepStop(s), change: 'removed' }))];
}

/** What the person tapped: one per kind of thing. A person and a computer never stand together. */
export interface Tags { person?: string; computer?: string; app?: string; state?: FlowState; kind?: FlowKind }
export type TagKind = keyof Tags;
export const TAG_ORDER: TagKind[] = ['person', 'computer', 'kind', 'app', 'state'];

export const hits = (i: FlowItem, t: Tags) => (!t.person || i.person === t.person) && (!t.computer || i.computer === t.computer)
  && (!t.app || (i.apps as string[]).includes(t.app)) && (!t.state || i.state === t.state) && (!t.kind || i.kind === t.kind);
export const tagged = (t: Tags) => TAG_ORDER.some((k) => !!t[k]);

/** Tapping adds to what is tagged while something still matches; otherwise it starts again from what was tapped. Tapping a tag again takes it away. */
export function tapTag<K extends TagKind>(tags: Tags, kind: K, value: NonNullable<Tags[K]>, items: readonly FlowItem[]): Tags {
  if (tags[kind] === value) { const rest = { ...tags }; delete rest[kind]; return rest; }
  const next: Tags = { ...tags, [kind]: value };
  if (kind === 'person') delete next.computer;
  if (kind === 'computer') delete next.person;
  return items.some((i) => hits(i, next)) ? next : { [kind]: value };
}

export interface Names { people: readonly FlowPerson[]; computers: readonly FlowComputer[]; items: readonly FlowItem[] }
export type Said = { do: 'tags'; tags: Tags } | { do: 'open'; key: string };

/** Words that only point at the map. Anything else in a message makes it one for the agent. */
const FILLER = new Set('a an the show me us only just what whats which who whose uses use using used with for of on in at by from and to is are everything everyone all automation automations thing things computer computers my mine please go find see that now does do s run runs open it'.split(' '));
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[’']/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * "What uses Gmail", "show Maya", "running": a message that only names things
 * on the map moves the map, at once and without a model. Null when it says
 * anything more, so "email Maya when Gmail is slow" is never mistaken for one.
 */
export function readScope(text: string, names: Names): Said | null {
  let rest = ` ${norm(text)} `;
  if (!rest.trim()) return null;
  const take = (word: string | undefined) => {
    const w = word ? norm(word) : '';
    if (!w || !rest.includes(` ${w} `)) return false;
    rest = rest.replace(` ${w} `, ' ');
    return true;
  };
  const longest = <T,>(list: readonly T[], name: (x: T) => string) => [...list].sort((a, b) => name(b).length - name(a).length);
  const named = longest(names.items.filter((i) => i.kind !== 'agent'), (i) => i.title).find((i) => take(i.title));
  const tags: Tags = {};
  const computer = longest(names.computers, (c) => c.name).find((c) => take(c.name));
  if (computer) tags.computer = computer.id;
  const apps = [...new Set(names.items.flatMap((i) => i.apps as string[]))];
  tags.app = longest(apps, appName).find((a) => take(appName(a)) || take(a));
  if (!computer) tags.person = longest(names.people, (p) => p.name).find((p) => take(p.name))?.id;
  for (const s of ['needs', 'running', 'waiting'] as const) if (!tags.state && (take(tx(STATES[s])) || (s === 'needs' && (take('needs me') || take('need me') || take('needs you'))) || take(STATES[s]))) tags.state = s;
  for (const k of Object.keys(KINDS) as FlowKind[]) if (!tags.kind && (take(tx(KINDS[k])) || take(KINDS[k]))) tags.kind = k;
  const all = /\b(everything|everyone|all)\b/.test(rest) || take(tx('Everything'));
  if (rest.split(' ').some((w) => w && !FILLER.has(w))) return null;
  for (const k of TAG_ORDER) if (!tags[k]) delete tags[k];
  if (named && !tagged(tags)) return { do: 'open', key: named.key };
  return tagged(tags) || all ? { do: 'tags', tags } : null;
}
