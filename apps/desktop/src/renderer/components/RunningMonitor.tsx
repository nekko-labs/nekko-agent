import React, { useEffect, useState, useSyncExternalStore } from 'react';
import type { AutomationTask, BootedSimulator, EngineStatus, LocalModel, ProcessGroup, ProcessLine, ProcessOwner, ProcessesState, RunnerView, ProcessRow, RunningBuild, SessionSummary, SlotState } from '@nekko-agent/shared';
import { BUILD_AUTO_STOP_CHOICES, BUILD_AUTO_STOP_DEFAULT_MINUTES, BUILD_FAMILY_LABELS, BUILD_FAMILY_TITLES, MODALITY_LABELS, appTotal, buildIdleLabel, chatGroups, formatProcessCpu, formatProcessGpu, isShell, processLines, processesTotal, reasonText, runningBrowsers, runningBuilds, runningHarnesses, sessionLane, shortModelName, simulatorsForSession, sumTotals } from '@nekko-agent/shared';
import { useVisibleInterval } from '../visibleInterval.js';
import { runningSessionIds, useRunningSessionsSnapshot } from '../liveRuns.js';
import { useStore } from '../store.js';
import { stableSelector } from '../selectStable.js';
import { useWatchedComputer } from './ResourceMonitor.js';
import { useSimulators } from '../simulators.js';
import { openSimulatorAndChat, SimulatorRows } from './Simulators.js';
import { MonitorLiveRows } from './MonitorLiveRows.js';
import { StatusIcon, agentStatusOfLane } from './WorkspaceCard.js';
import { ENGINE_PROVIDER_ID } from './engine/localModelShortcuts.js';
import { SettingsIcon } from '../gentleface-icons.js';
import { ChevronIcon } from '../icons.js';
import { formatBytes, formatTokens, placementLabel, placementTitle } from './runtimes/verdict.js';
import { chatUsage, type ChatUsage } from '../tokenRate.js';
import { heavyChats } from '../usageBurst.js';
import { fmtTok } from './agent-console/transcript.js';

/**
 * The Running monitor (#4008, #4062): what Nekko is running and which chat
 * started it, in one place. Each kind is one summary line (its memory, CPU
 * and GPU) that opens to its rows: Nekko itself, Agents (each with its tokens
 * per minute, opening again to its processes), CI runners, Local models, Automations,
 * Simulators and Browsers.
 * Every kind but Nekko shows only while something in it runs, the open ones
 * are remembered, and the panel grows and shrinks with what is open.
 */

/** How often the processes and the engine are read while the monitor is on screen. */
export const RUNNING_POLL_MS = 5000;
/** Lines shown per agent before "N more". */
const LINES_PER_AGENT = 6;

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

/** What a CI runner's VM does while it has no job; it holds its memory all the same. */
const VM_WITHOUT_JOB: Partial<Record<SlotState, string>> = { starting: 'Starting a VM', ready: 'VM ready for a CI job', cleaning: 'Deleting the VM', saving: 'Preparing a saved VM' };

/** Every CI runner VM on this computer, by its job when it has one; empty where it hosts no runner. */
function useRunnerVms(initial?: RunnerView[]) {
  const [views, setViews] = useState<RunnerView[]>(initial ?? []);
  useEffect(() => {
    if (initial || !window.nekko.listRunners) return;
    let live = true;
    void window.nekko.listRunners().then((v) => { if (live) setViews(v); }, () => {});
    const off = window.nekko.onRunnersChanged?.((v) => setViews(v));
    return () => { live = false; off?.(); };
  }, [initial]);
  return views.flatMap((v) => v.slots.flatMap((s, i) => {
    const busy = s.state === 'running' || s.state === 'draining';
    const name = busy ? s.job?.job ?? s.jobName ?? 'Starting a job' : s.pausedWhy?.length ? `Saved VM paused: ${reasonText(s.pausedWhy[0]).short}` : VM_WITHOUT_JOB[s.state];
    return name ? [{ key: `${v.config.id}:${s.vm ?? i}`, runner: v.config.label, name, busy, repo: s.job?.repo, since: s.since }] : [];
  }));
}

// Which lines are open, shared by the dock and the chip's panel and kept across restarts.
const OPEN_KEY = 'nekko.running.open';
const MAX_OPEN_AGENTS = 20;
const openListeners = new Set<() => void>();
let openKeys: ReadonlySet<string> = readOpen();
function readOpen(): ReadonlySet<string> {
  try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]') as string[]); } catch { return new Set(); }
}
function setOpen(key: string, open: boolean) {
  const keys = [...openKeys].filter((k) => k !== key);
  if (open) keys.push(key);
  // Agents come and go: keep the kinds and only the latest few agents.
  const chats = keys.filter((k) => k.startsWith('chat:'));
  const kept = keys.filter((k) => !k.startsWith('chat:') || chats.indexOf(k) >= chats.length - MAX_OPEN_AGENTS);
  openKeys = new Set(kept);
  try { localStorage.setItem(OPEN_KEY, JSON.stringify(kept)); } catch { /* private mode */ }
  openListeners.forEach((l) => l());
}
function subscribeOpen(l: () => void) { openListeners.add(l); return () => { openListeners.delete(l); }; }
/** Whether `key` is open, and its toggle. */
export function useRunningOpen(key: string): [boolean, () => void] {
  const open = useSyncExternalStore(subscribeOpen, () => openKeys.has(key), () => false);
  return [open, () => setOpen(key, !open)];
}
/** Tests start from everything folded. */
export function resetRunningOpen() { openKeys = new Set(); openListeners.forEach((l) => l()); }

export interface RunningMonitorProps {
  tasks: AutomationTask[];
  /** Chats with a turn running now. */
  running: Set<string>;
  now: number;
  /** Opens a chat; the Agent board puts it on the wall, elsewhere it opens in a pane. */
  onOpenChat?: (id: string) => void;
  /** The total's label: the chip's panel says Running; the dock, already titled Running, says Total. */
  totalLabel?: string;
  /** Test and fixture data in place of the live reads. */
  initial?: { processes?: ProcessesState | null; engine?: { status: EngineStatus | null; models: LocalModel[] }; runners?: RunnerView[] };
}

export function RunningMonitor({ tasks, running, now, onOpenChat, totalLabel = 'Total', initial }: RunningMonitorProps) {
  const computer = useWatchedComputer();
  const sessions = useStore(sessionsSel);
  const openChatPane = useStore((s) => s.openChatPane);
  const open = onOpenChat ?? openChatPane;
  const [processes, refreshProcesses] = useProcesses(initial?.processes);
  const engine = useEngine(computer, initial?.engine);
  const vms = useRunnerVms(initial?.runners);
  const session = (id: string) => sessions.find((s) => s.id === id);
  const title = (id: string) => session(id)?.title?.trim() || 'Untitled chat';
  const view = processes?.view;
  const byChat = view ? chatGroups(view) : new Map<string, ProcessGroup>();

  // Watching a connected computer: only its models are read; the rest is this computer's.
  const local = !computer;
  const runningTasks = local ? tasks.filter((t) => t.lastSessionId && running.has(t.lastSessionId)) : [];
  const automationChats = new Set(runningTasks.map((t) => t.lastSessionId!));
  const agentGroups = local && view ? view.groups.filter((g) => g.owner.kind === 'chat' && !automationChats.has(g.owner.sessionId)) : [];
  const simulators = useSimulators();
  const harnesses = local && view ? runningHarnesses(view) : [];
  const browsers = local && view ? runningBrowsers(view) : [];
  const builds = local && view ? runningBuilds(view) : [];
  const resident = engine.status?.running ? engine.status.resident : [];
  const groups = local ? view?.groups.filter((g) => g.owner.kind === 'model') ?? [] : [];
  const modelGroup = (id: string) => groups.find((g) => g.owner.kind === 'model' && g.owner.modelId === id);
  const otherModels = groups.filter((g) => {
    const { owner } = g;
    return owner.kind === 'model' && !resident.some((r) => r.id === owner.modelId);
  });
  const modelCount = resident.length + otherModels.length;
  const ownerTitle = (o?: ProcessOwner) => o?.kind === 'chat' ? title(o.sessionId) : o?.kind === 'terminal' || o?.kind === 'connector' ? o.name : 'Nekko';
  const openOwner = (o?: ProcessOwner) => o?.kind === 'chat' ? () => open(o.sessionId) : undefined;

  const sections: React.ReactNode[] = [];
  const ciProcesses = local && view ? view.service.processes.filter((p) => helperKind(p.name) === 'CI runners') : [];
  if (local && view) {
    // Keep the raw snapshot for Total, excluding separately listed processes only from Nekko.
    const external = new Set(harnesses.filter((h) => !h.owner).map((h) => h.pid));
    for (const p of ciProcesses) external.add(p.pid);
    const processes = view.service.processes.filter((p) => !external.has(p.pid));
    const service = external.size ? { processes, ...sumTotals(processes) } : view.service;
    sections.push(<NekkoSection key="nekko" view={{ ...view, service }} />);
  }
  // An agent is a chat with programs running, or one that used tokens in the last minute (a cloud model runs none).
  const usage = useChatUsage(sessions, !!local);
  const usageOf = new Map(usage.map((u) => [u.id, u]));
  const agents = agentEntries(agentGroups, usage, automationChats);
  if (agents.length) {
    const rate = agents.reduce((t, a) => t + (a.usage?.perMin ?? 0), 0);
    const heavy = heavyChats();
    sections.push(<Section key="agents" name="agents" label="Agents" count={agents.length} usage={agentGroups.length ? sumTotals(agentGroups) : undefined} summary={rate ? [tokRate(rate)] : undefined}>
      {agents.map(({ id, group, usage: u }) => {
        const s = session(id);
        const { lane, blocked } = sessionLane({ running: running.has(id), stalled: s?.stalled });
        return <ChatProcesses key={id} id={id} group={group} usage={u} heavy={heavy.has(id)} model={s?.modelId} devices={simulatorsForSession(simulators, id)} title={title(id)} status={agentStatusOfLane(lane, blocked)} onOpen={() => open(id)} onStopped={refreshProcesses} />;
      })}
    </Section>);
  }
  if (vms.length || ciProcesses.length) {
    // VM state and process samples arrive separately. Count VMs when known, not their helpers too.
    sections.push(<Section key="ciRunners" name="ciRunners" label="CI runners" count={vms.length || ciProcesses.length} usage={ciProcesses.length ? sumTotals(ciProcesses) : undefined}>
      {vms.map((j) => <div key={j.key} className="running-monitor__row running-monitor__item" data-running-ci-job>
        <span className="running-monitor__mark"><StatusIcon status={j.busy ? 'working' : 'idle'} /></span>
        <button type="button" className="running-monitor__link" title={`${j.repo ? `${j.repo} · ` : ''}CI runner ${j.runner}. Open CI runners`} onClick={() => { useStore.setState({ ciRunnersFocus: true }); useStore.getState().setView('workflows'); }}>{j.name}</button>
        <span className="running-monitor__usage">{elapsed(now / 1000 - j.since)}</span>
      </div>)}
      {ciProcesses.map((p) => <div key={p.pid} title={`${p.name} · ${p.pid}`} className="running-monitor__row running-monitor__item">
        <span className="running-monitor__name">{isVm(p.name) ? 'Virtual machine' : p.name} · {p.pid}</span><Usage {...p} />
      </div>)}
    </Section>);
  }
  if (modelCount) {
    const vram = resident.reduce((t, r) => t + (r.vramBytes ?? r.sizeBytes ?? 0), 0);
    const { gpu, bytes } = sumTotals(groups);
    sections.push(<Section key="models" name="localModels" label="Local models" count={modelCount} summary={[vram ? formatBytes(vram) + ' VRAM' : '', bytes && !vram ? formatBytes(bytes) + ' RAM' : '', formatProcessGpu(gpu)]}>
      {resident.length > 0 && engine.status && <LoadedModels computer={computer} status={engine.status} models={engine.models} groupOf={modelGroup} onChanged={engine.refresh} />}
      {otherModels.map((g) => g.owner.kind === 'model' && <div className="monitors-dock__local-model running-monitor__item" key={g.owner.modelId}>
        <strong className="monitors-dock__provider-name">{g.owner.modelId}</strong>
        <ModelProcesses group={g} />
      </div>)}
    </Section>);
  }
  if (runningTasks.length) {
    const taskGroups = runningTasks.map((t) => byChat.get(t.lastSessionId!)).filter((g): g is ProcessGroup => !!g);
    sections.push(<Section key="automations" name="automations" label="Automations" count={runningTasks.length} usage={taskGroups.length ? sumTotals(taskGroups) : undefined}>
      {runningTasks.map((t) => {
        const g = byChat.get(t.lastSessionId!);
        return <div key={t.id} className="running-monitor__row running-monitor__item" data-running-task={t.id}>
          <span className="running-monitor__mark"><StatusIcon status="working" /></span>
          <button type="button" className="running-monitor__link" title={`${t.title}. Open this automation's chat`} onClick={() => open(t.lastSessionId!)}>{t.title}</button>
          {(g || usageOf.has(t.lastSessionId!)) && <Usage {...g} rate={usageOf.get(t.lastSessionId!)?.perMin} />}
        </div>;
      })}
    </Section>);
  }
  // Simulators are this computer's; they keep their own rows, under the same kind of line.
  if (local) {
    sections.push(<SimulatorRows key="simulators" renderGroup={({ count, cpu }, body) => (
      <Section name="simulators" label="Simulators" count={count} summary={[formatProcessCpu(cpu)]}>{body}</Section>
    )} />);
  }
  if (harnesses.length) {
    sections.push(<Section key="harnesses" name="harnesses" label="Test harnesses" count={harnesses.length} usage={sumTotals(harnesses)}>
      {harnesses.map((h) => <WorkloadRow key={h.pid} item={h} kind="harness" chat={h.owner ? ownerTitle(h.owner) : 'Unassigned'} onOpen={openOwner(h.owner)} onStopped={refreshProcesses} />)}
    </Section>);
  }
  // Build daemons by family (Android, .NET): what a build leaves running, the chat that built last, how long idle.
  if (builds.length) {
    const all = builds.flatMap((f) => f.builds);
    sections.push(<Section key="builds" name="builds" label="Builds" count={all.length} usage={sumTotals(all)}>
      {builds.map((f) => <div key={f.family} className="running-monitor__build-family" data-running-build-family={f.family}>
        <p className="running-monitor__family" title={BUILD_FAMILY_TITLES[f.family]}>{BUILD_FAMILY_LABELS[f.family] ?? f.family}</p>
        {f.builds.map((b) => <BuildRow key={b.pid} build={b} chat={ownerTitle(b.owner)} onOpen={openOwner(b.owner)} onStopped={refreshProcesses} />)}
      </div>)}
      <BuildAutoStop />
    </Section>);
  }
  if (browsers.length) {
    sections.push(<Section key="browsers" name="browsers" label="Browsers" count={browsers.length} usage={sumTotals(browsers)}>
      {browsers.map((b) => <WorkloadRow key={b.pid} item={b} kind="browser" chat={ownerTitle(b.owner)} onOpen={openOwner(b.owner)} onStopped={refreshProcesses} />)}
    </Section>);
  }

  const total = view && local ? processesTotal(view) : null;
  const quiet = !agents.length && !modelCount && !runningTasks.length && !vms.length && !ciProcesses.length && !browsers.length && !builds.length && !harnesses.length && !(local && simulators?.devices.length);
  return <div className="monitors-dock__metrics running-monitor" data-running-monitor>
    {total && <div className="running-monitor__total" data-running-total><span>{totalLabel}</span><Usage {...total} /></div>}
    <MonitorLiveRows key={computer ? `remote:${computer}` : 'local'}>{sections}</MonitorLiveRows>
    {quiet && <p className="monitors-dock__note running-monitor__quiet" data-running-quiet>{local ? 'No agent work, models or automations running.' : 'No models loaded on that computer.'}</p>}
  </div>;
}

/**
 * The same monitor where the Agent board's dock is not on screen (the monitor
 * chip's panel in the title bar): it reads the automations and the running
 * chats itself.
 */
export function RunningPanel() {
  const { tasks, running } = useRunningInputs();
  return <RunningMonitor tasks={tasks} running={running} now={Date.now()} totalLabel="Running" />;
}

/** The automations and the chats with a turn running, read where the Agent board does not hand them in. */
function useRunningInputs() {
  const snapshot = useRunningSessionsSnapshot();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const running = React.useMemo(() => new Set(runningSessionIds()), [snapshot]);
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  useEffect(() => {
    void window.nekko.listTasks().then(setTasks).catch(() => setTasks([]));
    return window.nekko.onTasksUpdated(setTasks);
  }, []);
  return { tasks, running };
}

export interface RunningSummary {
  /** What Nekko and everything it runs hold in memory; null while unread, or watching another computer. */
  bytes: number | null;
  /** Tokens every chat used in the last minute; 0 when none did, or watching another computer. */
  tokPerMin: number;
  /** Whether any chat is using tokens far faster than usual (`usageBurst.ts`). */
  heavy: boolean;
  /** Agents with processes running or tokens flowing, automations left out, as the panel's Agents line counts them. */
  agents: number;
  /** Models the engine holds, on the computer the monitors watch. */
  models: number;
}

/**
 * The Running monitor in one line's worth of numbers, for the title-bar chip:
 * the panel's total memory, its Agents count and its Local models count.
 */
export function useRunningSummary(): RunningSummary {
  const computer = useWatchedComputer();
  const { tasks, running } = useRunningInputs();
  const [processes] = useProcesses();
  const [models, setModels] = useState<string[]>([]);
  useVisibleInterval(async (live) => {
    const s = await (computer ? window.nekko.computerEngineStatus(computer) : window.nekko.engineStatus()).catch(() => null) as EngineStatus | null;
    if (live()) setModels(s?.running ? s.resident.map((r) => r.id) : []);
  }, RUNNING_POLL_MS, { immediate: true, deps: [computer] });
  const view = !computer ? processes?.view : undefined;
  const automationChats = new Set(tasks.filter((t) => t.lastSessionId && running.has(t.lastSessionId)).map((t) => t.lastSessionId!));
  const groups = view ? view.groups.filter((g) => g.owner.kind === 'chat' && !automationChats.has(g.owner.sessionId)) : [];
  const ids = new Set(models);
  for (const g of view?.groups ?? []) if (g.owner.kind === 'model') ids.add(g.owner.modelId);
  const usage = useChatUsage(useStore(sessionsSel), !computer);
  const heavy = heavyChats();
  return { bytes: view ? processesTotal(view).bytes : null, agents: agentEntries(groups, usage, automationChats).length, models: ids.size, tokPerMin: usage.reduce((t, u) => t + u.perMin, 0), heavy: usage.some((u) => heavy.has(u.id)) };
}

/** How often the Usage line and the chip's rate are recounted while on screen. */
export const USAGE_POLL_MS = 2000;

/** Each chat's tokens per minute, recounted while on screen; this computer's chats only. */
function useChatUsage(sessions: SessionSummary[], local: boolean): ChatUsage[] {
  const [now, setNow] = useState(Date.now);
  useVisibleInterval(() => setNow(Date.now()), USAGE_POLL_MS);
  return local ? chatUsage(now, sessions) : [];
}

/** One agent in the list: its chat, the programs it runs and the tokens it uses, either or both. */
interface AgentEntry { id: string; group?: ProcessGroup; usage?: ChatUsage }

/**
 * The Agents list: every chat with programs running or tokens used in the last
 * minute, automations' chats left out (Automations lists them). Agents using
 * tokens lead, fastest first; the rest keep the daemon's order, largest first.
 */
export function agentEntries(groups: ProcessGroup[], usage: ChatUsage[], automationChats: ReadonlySet<string>): AgentEntry[] {
  const usageOf = new Map(usage.map((u) => [u.id, u]));
  const entries: AgentEntry[] = groups.flatMap((g) => g.owner.kind === 'chat' ? [{ id: g.owner.sessionId, group: g, usage: usageOf.get(g.owner.sessionId) }] : []);
  const listed = new Set(entries.map((e) => e.id));
  for (const u of usage) if (!listed.has(u.id) && !automationChats.has(u.id)) entries.push({ id: u.id, usage: u });
  return entries.sort((x, y) => (y.usage?.perMin ?? 0) - (x.usage?.perMin ?? 0));
}

const tokRate = (perMin: number) => `${fmtTok(perMin)} tok/min`;

/** The body under a line: height eases open and shut, and folded rows leave the tab order. */
function Fold({ open, children }: { open: boolean; children: React.ReactNode }) {
  return <div className="running-fold" data-open={open || undefined} inert={!open}><div className="running-fold__inner">{children}</div></div>;
}

/** A kind's line: its name and count, what it uses, and its rows folded under it. */
function Section({ name, label, count, usage, summary, children }: { name: string; label: string; count?: number; usage?: { bytes: number; cpu: number; gpu?: number }; summary?: string[]; children: React.ReactNode }) {
  const numbers = [...(usage ? usageParts(usage) : []), ...(summary ?? [])].filter(Boolean);
  const [open, toggle] = useRunningOpen(name);
  return <section className="running-monitor__section" data-running-section={name} data-open={open || undefined} aria-label={label}>
    <button type="button" className="running-monitor__summary" aria-expanded={open} onClick={toggle}>
      <ChevronIcon className="running-monitor__chevron" />
      <span className="running-monitor__label">{label}{count != null && <span className="running-monitor__count"> · {count}</span>}</span>
      {numbers.length > 0 && <span className="running-monitor__usage">{numbers.join(' · ')}</span>}
    </button>
    <Fold open={open}><MonitorLiveRows visible={open}>{children}</MonitorLiveRows></Fold>
  </section>;
}

/** Memory, then CPU and GPU only when busy. */
function usageParts({ bytes, cpu, gpu }: { bytes: number; cpu: number; gpu?: number }): string[] {
  return [formatBytes(bytes), formatProcessCpu(cpu), formatProcessGpu(gpu)].filter(Boolean);
}

/** Memory, CPU and GPU, then tokens per minute when given, right-aligned and faint. */
function Usage({ bytes, cpu = 0, gpu, rate }: { bytes?: number; cpu?: number; gpu?: number; rate?: number }) {
  const parts = [...(bytes != null ? usageParts({ bytes, cpu, gpu }) : []), rate ? tokRate(rate) : ''].filter(Boolean);
  // A line may break between readings, never inside one.
  return <span className="running-monitor__usage">{parts.map((p, i) => <React.Fragment key={i}>{i > 0 && ' '}<span className="running-monitor__reading">{p}{i < parts.length - 1 && ' ·'}</span></React.Fragment>)}</span>;
}

/** The process macOS runs a VM in (its name may be cut short). */
const isVm = (name: string) => name.toLowerCase().startsWith('com.apple.virtualization.virtua');

/** Only classify service helpers. A Git process in a chat is still that chat's work. */
function helperKind(name: string) {
  const exe = name.toLowerCase().replace(/\.exe$/, '');
  if (/^(nekkod|nekko agent( service)?)$/.test(exe)) return 'Nekko engine';
  if (/^(git($|-)|gh$)/.test(exe)) return 'Git manager';
  if (/^(hypergate|ssh|nekko-relay|nekko-cloud)$/.test(exe)) return 'Connections';
  if (isVm(exe) || exe === 'nekko-vm') return 'CI runners';
  if (/^(nvidia-smi|rocm-smi|powermetrics)$/.test(exe)) return 'Hardware';
  if (isShell(exe)) return 'Shells';
  return 'Other helpers';
}

type CoreItem = { key: string; label: string; bytes: number; cpu: number; gpu?: number };

function CoreGroup({ label, items }: { label: string; items: CoreItem[] }) {
  const [open, toggle] = useRunningOpen('core:' + label);
  return <div className="running-monitor__chat" data-running-core={label}>
    <button type="button" className="running-monitor__summary running-monitor__core" aria-expanded={open} onClick={toggle}>
      <ChevronIcon className="running-monitor__chevron" />
      <span className="running-monitor__label">{label}<span className="running-monitor__count"> · {items.length}</span></span>
      <Usage {...sumTotals(items)} />
    </button>
    <Fold open={open}><MonitorLiveRows visible={open}>
      {items.map((item) => <div key={item.key} className="running-monitor__row running-monitor__process" title={item.label}>
        <span className="running-monitor__name">{item.label}</span><Usage bytes={item.bytes} cpu={item.cpu} gpu={item.gpu} />
      </div>)}
    </MonitorLiveRows></Fold>
  </div>;
}

function NekkoSection({ view }: { view: ProcessesState['view'] }) {
  const groups = new Map<string, CoreItem[]>();
  const add = (label: string, item: CoreItem) => {
    const rows = groups.get(label) ?? [];
    rows.push(item);
    groups.set(label, rows);
  };
  for (const p of view.service.processes) {
    const name = p.name === 'nekkod' ? 'Nekko Agent Service' : p.name;
    add(helperKind(p.name), { ...p, key: String(p.pid), label: name + ' · ' + p.pid });
  }
  for (const g of view.groups) {
    const o = g.owner;
    if (o.kind === 'connector' || o.kind === 'terminal') {
      add(o.kind === 'connector' ? 'Connections' : 'Terminals', { ...g, key: o.kind + ':' + o.id, label: o.name });
    }
  }
  return <Section name="nekko" label="Nekko" usage={appTotal(view)}>
    {view.window && <div key="window" className="running-monitor__row running-monitor__item" data-running-core="window"><span className="running-monitor__name">App window</span><Usage {...view.window} /></div>}
    {['Nekko engine', 'Git manager', 'Connections', 'Terminals', 'Hardware', 'Shells', 'Other helpers'].map((label) => {
      const items = groups.get(label);
      return items && <CoreGroup key={label} label={label} items={items} />;
    })}
  </Section>;
}

/** Stop one process and what it started, with a toast either way. */
function useStop(onStopped: () => void) {
  const [stopping, setStopping] = useState<number | null>(null);
  const stop = async (pid: number, name: string) => {
    if (!window.nekko.processesStop) return;
    setStopping(pid);
    const res = await window.nekko.processesStop(pid).catch((e: Error) => ({ ok: false, stopped: 0, message: e.message }));
    setStopping(null);
    const store = useStore.getState();
    if (res.ok) store.pushToast('success', `Stopped ${name}.`);
    else store.pushToast('error', `Couldn't stop ${name}${'message' in res && res.message ? `: ${res.message}` : '.'}`);
    onStopped();
  };
  return { stopping, stop };
}

/**
 * One agent: its status, chat and tokens per minute; under it the app it runs
 * in, its model and what its programs use. The rate is tinted: a faint green,
 * amber when the agent uses far more than usual. With programs it opens to them; without, it opens the chat.
 */
function ChatProcesses({ id, group, usage, heavy, model, devices, title, status, onOpen, onStopped }: { id: string; group?: ProcessGroup; usage?: ChatUsage; heavy: boolean; model?: string; devices: BootedSimulator[]; title: string; status: ReturnType<typeof agentStatusOfLane>; onOpen: () => void; onStopped: () => void }) {
  const [open, toggle] = useRunningOpen(`chat:${id}`);
  const [all, setAll] = useState(false);
  const { stopping, stop } = useStop(onStopped);
  const lines = group ? processLines(group) : [];
  const shown = all ? lines : lines.slice(0, LINES_PER_AGENT);
  const more = lines.length - shown.length;
  // The app it runs in, or its process count where it runs in none (the count is in the tooltip); then its model and sub-agents.
  const detail = [group ? group.app ?? processCount(group.count) : '', model ? shortModelName(model) : '', usage?.subagents ? `${usage.subagents} ${usage.subagents === 1 ? 'subagent' : 'subagents'}` : ''].filter(Boolean).join(' · ');
  const tip = [title, detail, group?.app ? processCount(group.count) : '', usage ? tokRate(usage.perMin) : ''].filter(Boolean).join(' · ');
  return <div className="running-monitor__chat" data-running-chat={id} data-open={group && open || undefined}>
    <button type="button" className="running-monitor__agent" aria-expanded={group ? open : undefined} data-heavy={heavy || undefined} title={group ? tip : `${tip}. Open this chat`} onClick={group ? toggle : onOpen}>
      <span className="running-monitor__mark"><StatusIcon status={status} /></span>
      <span className="running-monitor__agent-text">
        <span className="running-monitor__agent-line">
          <span className="running-monitor__chat-title">{title}</span>
          {usage && <span className="running-monitor__usage running-monitor__rate">{tokRate(usage.perMin)}</span>}
          {group && <ChevronIcon className="running-monitor__chevron" />}
        </span>
        <span className="running-monitor__agent-line"><span className="running-monitor__app">{detail}</span>{group && <Usage {...group} />}</span>
      </span>
    </button>
    {group && <Fold open={open}>
      {devices.map((d) => <div key={d.id} className="running-monitor__row running-monitor__process" data-running-device={d.id}>
        <button type="button" className="running-monitor__link" title={'Last used by this chat. Open ' + d.name} onClick={() => openSimulatorAndChat(d, onOpen)}>Simulator · {d.name}</button>
      </div>)}
      <MonitorLiveRows visible={open}>{shown.map((l) => <ProcessLineRow key={l.key} line={l} stopping={stopping} onStop={stop} />)}</MonitorLiveRows>
      {more > 0 && <button type="button" className="monitors-dock__text-button running-monitor__more" onClick={() => setAll(true)}>{more} more</button>}
      <button type="button" className="monitors-dock__text-button running-monitor__open-chat" onClick={onOpen} title={`Open ${title}`}>Open chat</button>
    </Fold>}
  </div>;
}

/** A line of an agent's processes; Stop on hover where it applies (the chat's Stop ends its agent app). */
function ProcessLineRow({ line, stopping, onStop }: { line: ProcessLine; stopping: number | null; onStop: (pid: number, name: string) => void }) {
  const canStop = line.pid != null && !!window.nekko.processesStop;
  return <div className="running-monitor__row running-monitor__process" data-running-process={line.pid ?? line.key} data-running-line={line.kind} title={line.title}>
    <span className="running-monitor__name">{line.label}</span>
    <Usage bytes={line.bytes} cpu={line.cpu} gpu={line.gpu} />
    {canStop && <button type="button" className="monitors-dock__text-button running-monitor__stop" aria-label={`Stop ${line.label}`} disabled={stopping !== null} onClick={() => onStop(line.pid!, line.label)}>{stopping === line.pid ? 'Stopping…' : 'Stop'}</button>}
  </div>;
}

/** A browser or test runner: what it is, the chat behind it (which opens), what it uses, Stop. */
function WorkloadRow({ item, kind, chat, onOpen, onStopped }: { item: Pick<ProcessRow, 'name' | 'pid' | 'bytes' | 'cpu' | 'gpu'>; kind: 'browser' | 'harness'; chat: string; onOpen?: () => void; onStopped: () => void }) {
  const { stopping, stop } = useStop(onStopped);
  return <div className="running-monitor__row running-monitor__process running-monitor__browser" data-running-browser={kind === 'browser' ? item.pid : undefined} data-running-harness={kind === 'harness' ? item.pid : undefined}>
    {/* What it is takes the first line; the chat behind it and what it uses the second. */}
    <span className="running-monitor__agent-text">
      <span className="running-monitor__name running-monitor__browser-name" title={item.name}>{item.name}</span>
      <span className="running-monitor__agent-line">
        {onOpen
          ? <button type="button" className="running-monitor__app running-monitor__browser-chat" title={`${chat}. Open this chat`} onClick={onOpen}>{chat}</button>
          : <span className="running-monitor__app">{chat}</span>}
        <Usage {...item} />
      </span>
    </span>
    {window.nekko.processesStop && <button type="button" className="monitors-dock__text-button running-monitor__stop" aria-label={`Stop ${item.name}`} disabled={stopping !== null} onClick={() => void stop(item.pid, item.name)}>{stopping === item.pid ? 'Stopping…' : 'Stop'}</button>}
  </div>;
}

/** A build daemon: what it is, the chat that built last (which opens), how long it has idled and what it holds, Stop. */
function BuildRow({ build, chat, onOpen, onStopped }: { build: RunningBuild; chat: string; onOpen?: () => void; onStopped: () => void }) {
  const { stopping, stop } = useStop(onStopped);
  const label = build.build.label;
  // What it is takes the first line whole; the chat that built last (which gives way first), how long it has idled and what it holds the second.
  const usage = [buildIdleLabel(build.idleSecs), formatBytes(build.bytes), formatProcessCpu(build.cpu)].filter(Boolean).join(' · ');
  return <div className="running-monitor__row running-monitor__process running-monitor__browser" data-running-build={build.pid} data-running-build-tool={build.build.tool} title={build.command}>
    <span className="running-monitor__agent-text">
      <span className="running-monitor__name running-monitor__browser-name">{label}</span>
      <span className="running-monitor__agent-line">
        {onOpen
          ? <button type="button" className="running-monitor__app running-monitor__browser-chat" title={`${chat}. Open this chat`} onClick={onOpen}>{chat}</button>
          : <span className="running-monitor__app" title={chat}>{chat}</span>}
        <span className="running-monitor__usage">{usage}</span>
      </span>
    </span>
    {window.nekko.processesStop && <button type="button" className="monitors-dock__text-button running-monitor__stop" aria-label={`Stop ${label}`} disabled={stopping !== null} onClick={() => void stop(build.pid, label)}>{stopping === build.pid ? 'Stopping…' : 'Stop'}</button>}
  </div>;
}

/** When idle build daemons stop by themselves (`buildAutoStopMinutes`; 15 unless changed, 0 never). */
function BuildAutoStop() {
  const minutes = useStore((s) => s.settings?.buildAutoStopMinutes) ?? BUILD_AUTO_STOP_DEFAULT_MINUTES;
  const change = (value: number) => {
    window.nekko.updateSettings({ buildAutoStopMinutes: value })
      .then(() => useStore.getState().refreshSettings())
      .catch(() => {});
  };
  return <label className="running-monitor__auto-stop" title="Stop a build daemon an agent started once it has been idle this long. Never during a build, and never the adb server. The next build starts it again, a little slower." data-build-auto-stop>
    <span>Auto stop</span>
    <select className="input w-auto py-0.5 text-2xs" value={minutes} onChange={(e) => change(Number(e.target.value))}>
      {BUILD_AUTO_STOP_CHOICES.map(([m, text]) => <option key={m} value={m}>{text}</option>)}
      {!BUILD_AUTO_STOP_CHOICES.some(([m]) => m === minutes) && <option value={minutes}>After {minutes} min</option>}
    </select>
  </label>;
}

function ModelProcesses({ group }: { group?: ProcessGroup }) {
  return <>{group?.processes.map((p) => <div key={p.pid} className="running-monitor__item flex flex-col items-start" data-model-process={p.pid}>
    <span className="break-all">{p.name} · {p.pid}</span><Usage {...p} />
  </div>)}</>;
}

/**
 * The models the engine holds, idle ones included: where each runs, Unload,
 * and a jump to its settings. Loading another is the Models page's job.
 */
function LoadedModels({ computer, status, models, groupOf, onChanged }: { computer: string | null; status: EngineStatus; models: LocalModel[]; groupOf: (id: string) => ProcessGroup | undefined; onChanged: () => void }) {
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
      const bytes = r.vramBytes ?? r.sizeBytes;
      const rest = [kind, r.contextLength ? `${formatTokens(r.contextLength)} context` : null, bytes ? formatBytes(bytes) : null].filter((x): x is string => Boolean(x));
      return <div className="monitors-dock__local-model running-monitor__item" key={r.id} data-local-model={r.id}>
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
        <ModelProcesses group={groupOf(r.id)} />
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
