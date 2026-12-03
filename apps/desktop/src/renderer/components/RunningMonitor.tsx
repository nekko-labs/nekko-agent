import React, { useEffect, useState } from 'react';
import type { AutomationTask, EngineStatus, LocalModel, ProcessGroup, ProcessRow, ProcessesState, RunnerView, SessionSummary } from '@nekko-agent/shared';
import { MODALITY_LABELS, chatGroups, formatProcessCpu, processesTotal } from '@nekko-agent/shared';
import { useVisibleInterval } from '../visibleInterval.js';
import { runningSessionIds, useRunningSessionsSnapshot } from '../liveRuns.js';
import { useStore } from '../store.js';
import { stableSelector } from '../selectStable.js';
import { useWatchedComputer } from './ResourceMonitor.js';
import { SimulatorRows } from './Simulators.js';
import { StatusIcon } from './WorkspaceCard.js';
import { ENGINE_PROVIDER_ID } from './engine/localModelShortcuts.js';
import { SettingsIcon } from '../gentleface-icons.js';
import { formatBytes, formatTokens, placementLabel, placementTitle } from './runtimes/verdict.js';

/**
 * The Running monitor (#4008): what Nekko is running and which chat started
 * it, in one place. It took in the Local models and Automations monitors and
 * the Simulators group that sat in Hardware. Every section but Nekko shows
 * only while something in it runs, and every chat behind something opens.
 */

/** How often the processes and the engine are read while the monitor is on screen. */
export const RUNNING_POLL_MS = 5000;
/** Processes shown per chat before "N more". */
const ROWS_PER_CHAT = 3;

const sessionsSel = stableSelector((s: { sessions?: SessionSummary[] }) => s.sessions ?? []);

/** `processes:list`, while on screen; null until read, or where the host does not report it. */
export function useProcesses(initial?: ProcessesState | null): [ProcessesState | null, () => void] {
  const [state, setState] = useState<ProcessesState | null>(initial ?? null);
  const [tick, setTick] = useState(0);
  useVisibleInterval(async (live) => {
    if (initial !== undefined || !window.nekko.processesList) return;
    const next = await window.nekko.processesList().catch(() => null);
    if (live()) setState(next);
  }, RUNNING_POLL_MS, { immediate: true, deps: [tick] });
  return [state, () => setTick((n) => n + 1)];
}

/** What the engine holds, read while on screen (this computer, or the one the monitors watch). */
function useEngine(computer: string | null, initial?: { status: EngineStatus | null; models: LocalModel[] }) {
  const [status, setStatus] = useState<EngineStatus | null>(initial?.status ?? null);
  const [models, setModels] = useState<LocalModel[]>(initial?.models ?? []);
  const [tick, setTick] = useState(0);
  useVisibleInterval(async (live) => {
    if (initial) return;
    const [s, m] = computer
      ? [await window.nekko.computerEngineStatus(computer).catch(() => null) as EngineStatus | null, []]
      : await Promise.all([window.nekko.engineStatus().catch(() => null), window.nekko.engineModels().catch(() => [])]);
    if (!live()) return;
    setStatus(s); setModels(Array.isArray(m) ? m : []);
  }, RUNNING_POLL_MS, { immediate: true, deps: [computer, tick] });
  return { status, models, refresh: () => setTick((n) => n + 1) };
}

/** CI runner jobs in progress on this computer; empty where it hosts no runner. */
function useRunnerJobs(initial?: RunnerView[]) {
  const [views, setViews] = useState<RunnerView[]>(initial ?? []);
  useEffect(() => {
    if (initial || !window.nekko.listRunners) return;
    let live = true;
    void window.nekko.listRunners().then((v) => { if (live) setViews(v); }, () => {});
    const off = window.nekko.onRunnersChanged?.((v) => setViews(v));
    return () => { live = false; off?.(); };
  }, [initial]);
  return views.flatMap((v) => v.slots.filter((s) => s.state === 'running' || s.state === 'draining').map((s, i) => ({ key: `${v.config.id}:${s.vm ?? i}`, runner: v.config.label, name: s.job?.job ?? s.jobName ?? 'Starting a job', repo: s.job?.repo, since: s.since })));
}

export interface RunningMonitorProps {
  tasks: AutomationTask[];
  /** Chats with a turn running now. */
  running: Set<string>;
  now: number;
  /** Opens a chat; the Agent board puts it on the wall, elsewhere it opens in a pane. */
  onOpenChat?: (id: string) => void;
  /** Test and fixture data in place of the live reads. */
  initial?: { processes?: ProcessesState | null; engine?: { status: EngineStatus | null; models: LocalModel[] }; runners?: RunnerView[] };
}

export function RunningMonitor({ tasks, running, now, onOpenChat, initial }: RunningMonitorProps) {
  const computer = useWatchedComputer();
  const sessions = useStore(sessionsSel);
  const openChatPane = useStore((s) => s.openChatPane);
  const open = onOpenChat ?? openChatPane;
  const [processes, refreshProcesses] = useProcesses(initial?.processes);
  const engine = useEngine(computer, initial?.engine);
  const jobs = useRunnerJobs(initial?.runners);
  const title = (id: string) => sessions.find((s) => s.id === id)?.title?.trim() || 'Untitled chat';
  const view = processes?.view;
  const byChat = view ? chatGroups(view) : new Map<string, ProcessGroup>();

  // Watching a connected computer: only its models are read; the rest is this computer's.
  const local = !computer;
  const runningTasks = local ? tasks.filter((t) => t.lastSessionId && running.has(t.lastSessionId)) : [];
  const automationChats = new Set(runningTasks.map((t) => t.lastSessionId!));
  const agentGroups = local && view ? view.groups.filter((g) => g.owner.kind === 'chat' && !automationChats.has(g.owner.sessionId)) : [];
  const resident = engine.status?.running ? engine.status.resident : [];
  const modelGroup = (id: string) => view?.groups.find((g) => g.owner.kind === 'model' && g.owner.modelId === id);

  const sections: React.ReactNode[] = [];
  if (local && view) sections.push(<NekkoSection key="nekko" view={view} />);
  if (agentGroups.length) {
    sections.push(<Section key="agents" name="agents" label="Agents">
      {agentGroups.map((g) => g.owner.kind === 'chat' && <ChatProcesses key={g.owner.sessionId} group={g} title={title(g.owner.sessionId)} onOpen={() => open(g.owner.kind === 'chat' ? g.owner.sessionId : '')} onStopped={refreshProcesses} />)}
    </Section>);
  }
  if (resident.length) {
    sections.push(<Section key="models" name="localModels" label="Local models">
      <LoadedModels computer={computer} status={engine.status!} models={engine.models} bytesOf={(id) => modelGroup(id)?.bytes} onChanged={engine.refresh} />
    </Section>);
  }
  if (runningTasks.length || jobs.length) {
    sections.push(<Section key="automations" name="automations" label="Automations">
      {runningTasks.map((t) => {
        const g = byChat.get(t.lastSessionId!);
        return <div key={t.id} className="running-monitor__row" data-running-task={t.id}>
          <span className="running-monitor__mark"><StatusIcon status="working" /></span>
          <button type="button" className="running-monitor__link" title={`${t.title}. Open this automation's chat`} onClick={() => open(t.lastSessionId!)}>{t.title}</button>
          {g && <Usage bytes={g.bytes} cpu={g.cpu} />}
        </div>;
      })}
      {jobs.map((j) => <div key={j.key} className="running-monitor__row" data-running-ci-job>
        <span className="running-monitor__mark"><StatusIcon status="working" /></span>
        <button type="button" className="running-monitor__link" title={`${j.repo ? `${j.repo} · ` : ''}CI runner ${j.runner}. Open CI runners`} onClick={() => { useStore.setState({ ciRunnersFocus: true }); useStore.getState().setView('workflows'); }}>{j.name}</button>
        <span className="running-monitor__usage">{elapsed(now / 1000 - j.since)}</span>
      </div>)}
    </Section>);
  }
  // Simulators are this computer's, and draw their own folding header.
  const simulators = local ? <SimulatorRows key="simulators" /> : null;

  const quiet = !agentGroups.length && !resident.length && !runningTasks.length && !jobs.length;
  return <div className="monitors-dock__metrics running-monitor" data-running-monitor>
    {sections}
    {simulators}
    {quiet && <p className="monitors-dock__note running-monitor__quiet" data-running-quiet>{local ? 'No agent work, models or automations running.' : 'No models loaded on that computer.'}</p>}
  </div>;
}

/**
 * The same monitor where the Agent board's dock is not on screen (the monitor
 * chip's panel on every other tab): it reads the automations and the running
 * chats itself.
 */
export function RunningPanel() {
  const snapshot = useRunningSessionsSnapshot();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const running = React.useMemo(() => new Set(runningSessionIds()), [snapshot]);
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  useEffect(() => {
    void window.nekko.listTasks().then(setTasks).catch(() => setTasks([]));
    return window.nekko.onTasksUpdated(setTasks);
  }, []);
  return <RunningMonitor tasks={tasks} running={running} now={Date.now()} />;
}

function Section({ name, label, children }: { name: string; label: string; children: React.ReactNode }) {
  return <section className="running-monitor__section" data-running-section={name} aria-label={label}>
    <p className="monitors-dock__local-group-label">{label}</p>
    {children}
  </section>;
}

/** Memory and CPU, right-aligned and faint. */
function Usage({ bytes, cpu }: { bytes: number; cpu: number }) {
  const c = formatProcessCpu(cpu);
  return <span className="running-monitor__usage">{formatBytes(bytes)}{c && ` · ${c}`}</span>;
}

/** The app itself: always there, so its share is never a mystery. */
function NekkoSection({ view }: { view: NonNullable<ProcessesState['view']> }) {
  const total = processesTotal(view);
  const terminals = view.groups.filter((g) => g.owner.kind === 'terminal');
  const connectors = view.groups.filter((g) => g.owner.kind === 'connector');
  const sum = (gs: ProcessGroup[]) => gs.reduce((t, g) => ({ bytes: t.bytes + g.bytes, cpu: t.cpu + g.cpu }), { bytes: 0, cpu: 0 });
  const names = (gs: ProcessGroup[]) => gs.map((g) => (g.owner.kind === 'terminal' || g.owner.kind === 'connector' ? g.owner.name : '')).filter(Boolean).join(', ');
  const helpers = view.service.processes.slice(1).map((p) => p.name);
  return <section className="running-monitor__section" data-running-section="nekko" aria-label="Nekko">
    <div className="running-monitor__head">
      <p className="monitors-dock__local-group-label">Nekko</p>
      <span className="running-monitor__usage" title="Everything below together: the app, its service and what agents started">{formatBytes(total.bytes)} in all</span>
    </div>
    {view.window && <div className="running-monitor__row" data-running-core="window"><span className="running-monitor__name">App window</span><Usage bytes={view.window.bytes} cpu={view.window.cpu} /></div>}
    <div className="running-monitor__row" data-running-core="service" title={helpers.length ? `Also running: ${helpers.join(', ')}` : 'The engine: chats, tools, models and connectors'}>
      <span className="running-monitor__name">Nekko Agent Service</span><Usage bytes={view.service.bytes} cpu={view.service.cpu} />
    </div>
    {terminals.length > 0 && <div className="running-monitor__row" data-running-core="terminals" title={names(terminals)}><span className="running-monitor__name">Terminals · {terminals.length}</span><Usage {...sum(terminals)} /></div>}
    {connectors.length > 0 && <div className="running-monitor__row" data-running-core="connectors" title={names(connectors)}><span className="running-monitor__name">Connectors · {connectors.length}</span><Usage {...sum(connectors)} /></div>}
  </section>;
}

/** One chat's programs: the chat (which opens), then its largest processes, each with Stop. */
function ChatProcesses({ group, title, onOpen, onStopped }: { group: ProcessGroup; title: string; onOpen: () => void; onStopped: () => void }) {
  const [all, setAll] = useState(false);
  const [stopping, setStopping] = useState<number | null>(null);
  const rows = all ? group.processes : group.processes.slice(0, ROWS_PER_CHAT);
  const more = group.processes.length - rows.length;
  const stop = async (p: ProcessRow) => {
    if (!window.nekko.processesStop) return;
    setStopping(p.pid);
    const res = await window.nekko.processesStop(p.pid).catch((e: Error) => ({ ok: false, stopped: 0, message: e.message }));
    setStopping(null);
    const store = useStore.getState();
    if (res.ok) store.pushToast('success', `Stopped ${p.name}.`);
    else store.pushToast('error', `Couldn't stop ${p.name}${'message' in res && res.message ? `: ${res.message}` : '.'}`);
    onStopped();
  };
  return <div className="running-monitor__chat" data-running-chat={group.owner.kind === 'chat' ? group.owner.sessionId : undefined}>
    {/* The title gets the whole width; what it runs in and what it all costs sit under it. */}
    <button type="button" className="running-monitor__link running-monitor__chat-title" title={`${title}. Open this chat`} onClick={onOpen}>{title}</button>
    <div className="running-monitor__row running-monitor__chat-sub">
      <span className="running-monitor__app" title={processCount(group.count)}>{group.app ?? processCount(group.count)}</span>
      <Usage bytes={group.bytes} cpu={group.cpu} />
    </div>
    {rows.map((p) => <div key={p.pid} className="running-monitor__row running-monitor__process" data-running-process={p.pid} title={p.command ?? p.name}>
      <span className="running-monitor__name">{p.name}</span>
      <Usage bytes={p.bytes} cpu={p.cpu} />
      {/* The chat's own agent app stops with the chat (its Stop), not from here. */}
      {!p.root && window.nekko.processesStop && <button type="button" className="monitors-dock__text-button running-monitor__stop" aria-label={`Stop ${p.name}`} disabled={stopping !== null} onClick={() => void stop(p)}>{stopping === p.pid ? 'Stopping…' : 'Stop'}</button>}
    </div>)}
    {more > 0 && <button type="button" className="monitors-dock__text-button running-monitor__more" onClick={() => setAll(true)}>{more} more</button>}
    {all && group.processes.length > ROWS_PER_CHAT && <button type="button" className="monitors-dock__text-button running-monitor__more" onClick={() => setAll(false)}>Fewer</button>}
  </div>;
}

/**
 * The models the engine holds, idle ones included: where each runs, Unload,
 * and a jump to its settings. Loading another is the Models page's job.
 */
function LoadedModels({ computer, status, models, bytesOf, onChanged }: { computer: string | null; status: EngineStatus; models: LocalModel[]; bytesOf: (id: string) => number | undefined; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const store = useStore.getState;
  const library = new Map(models.map((m) => [m.id, m]));
  const resident = status.resident;
  const unloadOne = (id: string): Promise<{ ok: boolean; message?: string }> => computer
    ? window.nekko.computerModelServer(computer, 'model:unload', [ENGINE_PROVIDER_ID, id]).then(() => ({ ok: true }))
    : window.nekko.unloadModel(ENGINE_PROVIDER_ID, id);
  const act = async (id: string, run: () => Promise<{ ok: boolean; message?: string }>) => {
    setBusy(id);
    const res = await run().catch((e: Error) => ({ ok: false, message: e.message }));
    setBusy(null);
    if (!res.ok) store().pushToast('error', res.message || "Couldn't unload it.");
    onChanged();
  };
  const unloadAll = () => act('*', async () => {
    const results = await Promise.all(resident.map((r) => unloadOne(r.id).catch((e: Error) => ({ ok: false, message: e.message }))));
    return results.find((r) => !r.ok) ?? { ok: true };
  });
  return <>
    {resident.map((r) => {
      const split = r.loadedOn === 'gpu+cpu' || r.loadedOn === 'cpu';
      const model = library.get(r.id);
      const name = model?.name ?? r.id;
      const kind = model?.modality && model.modality !== 'chat' ? MODALITY_LABELS[model.modality] : null;
      const bytes = r.vramBytes ?? r.sizeBytes ?? bytesOf(r.id);
      const rest = [kind, r.contextLength ? `${formatTokens(r.contextLength)} context` : null, bytes ? formatBytes(bytes) : null].filter((x): x is string => Boolean(x));
      return <div className="monitors-dock__local-model" key={r.id} data-local-model={r.id}>
        <div className="monitors-dock__metric-row">
          <strong className="monitors-dock__provider-name" title={name}>{name}</strong>
          {!computer && <button type="button" className="monitors-dock__icon-action" data-local-model-settings={r.id} aria-label={`Open ${name} settings`} title={model?.modality === 'image' ? 'Picture settings' : 'Settings: GPU offload, context and memory'} onClick={() => store().openLocalModelSettings(r.id)}><SettingsIcon className="monitors-dock__icon" /></button>}
          <button type="button" className="monitors-dock__text-button" data-local-model-unload={r.id} aria-label={`Unload ${name}`} disabled={busy === r.id || busy === '*'} onClick={() => void act(r.id, () => unloadOne(r.id))}>{busy === r.id ? 'Unloading…' : 'Unload'}</button>
        </div>
        <p className="monitors-dock__note">
          {r.loadedOn && <span title={placementTitle(r)} style={split ? { color: 'var(--warning)' } : undefined}>{placementLabel(r)}</span>}
          {r.loadedOn && rest.length > 0 && ' · '}
          {rest.join(' · ')}
        </p>
      </div>;
    })}
    {resident.length > 1 && <button type="button" className="monitors-dock__text-button running-monitor__more" data-local-models-unload-all disabled={busy !== null} onClick={() => void unloadAll()}>{busy === '*' ? 'Unloading…' : 'Unload all'}</button>}
  </>;
}

const processCount = (n: number) => `${n} ${n === 1 ? 'process' : 'processes'}`;

/** `4 min`, `1 h 5 min`. */
function elapsed(secs: number): string {
  const m = Math.max(0, Math.round(secs / 60));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
