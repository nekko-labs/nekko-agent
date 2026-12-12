import { shortModelName } from './agent-console/SubagentCue.js';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage, IssueInfo, PlanStep, PrInfo, Session, SessionSummary } from '@nekko-agent/shared';
import { lastReplyInterrupted, parsePrUrl, planProgress } from '@nekko-agent/shared';
import { getLiveRun, runningSessionIds, useLiveRun, useLiveRunsVersion } from '../liveRuns.js';
import { planStepLinks, type PlanStepLinks, type ProjectLink } from '../planStepLinks.js';
import { sheetPlan } from '../claudeAgentPlan.js';
import { useShown } from '../simpleMode.js';
import { useStore } from '../store.js';
import { stableSelector } from '../selectStable.js';
import { CheckIcon, CloseIcon, RocketIcon, SlidersIcon, TagIcon, WarningIcon } from '../icons.js';
import { GfIcon } from '../gentleface-icons.js';
import type { ChatArtifact } from '../chatArtifacts.js';
import { canonicalPrUrl, progressAge, safeProgressLink } from './WorkProgress.js';
import { runPrAction } from './PrCard.js';
import { PLAN_DISPLAYS, type PlanDisplay } from '../planDisplay.js';
import { PLAN_FOLD_EASING, PlanTimeline, type PlanTimelineHandle, type StepDetail } from './PlanTimeline.js';
import { saveSettings } from '../settingsIndex.js';
import { PlanRow } from './PlanRow.js';
import { StatusIcon, type AgentStatus } from './WorkspaceCard.js';
import { PrStatusIcon, prStatus, prTone } from './SessionPrChip.js';
import { issueLook, useIssueInfo } from './PrLinkChip.js';
import { NO_STATUS, childActivity } from '../subagentActivity.js';
import { reducedMotionQuery } from '../motion.js';

/**
 * A step's status in words, and the detail behind it. A reported check names
 * the step; the step's own status is the fallback.
 */
export function stepDetail(step: Pick<PlanStep, 'status' | 'verification' | 'updatedAt' | 'note'>, paused: boolean): StepDetail & { running: boolean; check?: string; title: string } {
  const { status } = step;
  const v = step.verification;
  const check = v && v.status !== 'pending' && v.status !== 'unknown' ? v.status : undefined;
  // In progress: a running check, or an active step with no settled check. An
  // interrupted run pauses either one.
  const running = check === 'active' || (!check && status === 'active');
  const stepLabel = status === 'active' ? 'Working' : status === 'done' ? 'Done' : status === 'skipped' ? 'Skipped' : 'Pending';
  const checkLabel = v && `${(VERIFY[v.status] ?? VERIFY.unknown).label}${v.device ? ` on ${v.device}` : ''}`;
  const evidence = safeProgressLink(v?.evidenceUrl);
  const label = running && paused ? 'Paused' : checkLabel ?? stepLabel;
  const title = v ? `${label} · Agent-reported, not inferred from tool results · ${progressAge(step.updatedAt, Date.now(), ['active', 'pending'].includes(v.status))}${v.detail ? ' · ' + v.detail : ''}${evidence ? ' · Open evidence' : ''}` : label;
  return { status: label, detail: v?.detail || step.note, running, check, title };
}

/**
 * The step's bullet: a dotted ring while pending, the green rocket while
 * building, a check when done. A reported check outranks the step's own
 * status, so a done step whose check is still running shows the rocket, and a
 * failed or blocked check shows on the bullet rather than in a chip beside it.
 * With evidence attached, the bullet opens it, unless it sits inside the
 * timeline's dot button (`still`), which opens the plan instead.
 */
function StepMark({ step, paused, still, dot }: { step: Pick<PlanStep, 'id' | 'status' | 'verification' | 'updatedAt' | 'note'>; paused: boolean; still?: boolean; dot?: boolean }) {
  const { status } = step;
  const v = step.verification;
  const { status: label, running, check, title } = stepDetail(step, paused);
  const evidence = !still && safeProgressLink(v?.evidenceUrl);
  const glyph = running ? (paused
      ? <svg aria-hidden="true" className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ color: 'var(--accent)' }}><path d="M8 5v14M16 5v14" /></svg>
      : <span className="plan-mark-rocket status-rocket inline-grid place-items-center" aria-hidden="true"><RocketIcon className="h-4 w-4" /></span>)
    : check === 'passed' || (!check && status === 'done') ? <CheckIcon className="h-3 w-3 text-success" />
    : check === 'failed' ? <span className="grid place-items-center" style={{ color: 'var(--danger)' }}><CloseIcon className="h-3 w-3" /></span>
    : check === 'blocked' ? <span className="grid place-items-center" style={{ color: 'var(--warning)' }}><WarningIcon className="h-3 w-3" /></span>
    : status === 'skipped' ? <svg aria-hidden="true" className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ color: 'var(--ink-faint)' }}>
        <circle cx="12" cy="12" r="8" /><path d="M6 18 18 6" />
      </svg>
    // Pending: a dotted ring, still to come.
    : <svg aria-hidden="true" className="h-3 w-3" data-plan-pending viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" style={{ color: 'var(--ink-soft)' }}>
        {/* Ten even dots: the dash pattern divides a 40-unit path length exactly. */}
        <circle cx="12" cy="12" r="8" pathLength={40} strokeDasharray="0.01 3.99" />
      </svg>;
  const tl = dot ? step.id : undefined;
  if (evidence) return <button type="button" className="plan-sheet-mark plan-timeline-mark mt-1 grid h-3 w-3 shrink-0 place-items-center" data-tl-dot={tl} data-plan-check={v?.status} aria-label={label + ', open evidence'} title={title} onClick={(e) => { e.stopPropagation(); open(evidence); }}>{glyph}</button>;
  return <span className={`plan-timeline-mark grid h-3 w-3 shrink-0 place-items-center${still ? '' : ' mt-1'}`} data-tl-dot={tl} data-plan-check={v?.status} role="img" aria-label={label} title={still ? undefined : title}>{glyph}</span>;
}

/**
 * One PR as a chip: number, state, and CI from the PR poller's cached rollup.
 * The glyph's hue is the live status: an open PR takes its CI's colour, a
 * draft without CI stays grey, merged and closed take GitHub's.
 */
export function prChipLabel(url: string, info?: PrInfo): { text: string; tone: string } {
  const number = info?.number ?? parsePrUrl(url)?.number;
  if (!info) return { text: `PR #${number}`, tone: 'var(--ink-faint)' };
  if (info.state === 'merged') return { text: `PR #${number} · Merged`, tone: 'var(--merged-ink)' };
  if (info.state === 'closed') return { text: `PR #${number} · Closed`, tone: 'var(--danger)' };
  const p = info.checkProgress;
  const ci = info.checks === 'failing' ? 'CI failing' : info.checks === 'passing' ? 'CI passing' : info.checks === 'pending' ? (p?.total ? `CI ${p.completed} of ${p.total}` : 'CI running') : 'No CI';
  const tone = info.checks === 'failing' ? 'var(--danger)' : info.checks === 'pending' ? 'var(--warning)' : info.checks === 'passing' ? 'var(--success)' : prTone(info);
  return { text: `PR #${number} · ${info.isDraft ? 'Draft' : 'Open'} · ${ci}`, tone };
}

/** The approve, decline and merge round pills that fade in when the pointer is on a PR chip. */
// Keep action pills outside the plan scroller without measuring them as chips.
function placePrActions(host: HTMLElement) {
  const actions = host.querySelector<HTMLElement>('.plan-sheet-pr-actions');
  if (!actions) return;
  const r = host.getBoundingClientRect(), a = actions.getBoundingClientRect();
  actions.style.left = Math.max(8, Math.min(r.left, window.innerWidth - a.width - 8)) + 'px';
  actions.style.top = Math.max(8, r.top >= a.height ? r.top - a.height : r.bottom) + 'px';
}

function PrHoverActions({ url, info, sessionId }: { url: string; info?: PrInfo; sessionId: string }) {
  const [busy, setBusy] = useState<'approve' | 'close' | 'merge' | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    const place = () => placePrActions(host);
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [info]);
  if (!info || info.state !== 'open') return null;
  const act = async (action: 'approve' | 'close' | 'merge', e: React.MouseEvent) => {
    e.stopPropagation(); e.preventDefault();
    if (action === 'merge' && info.stack) { window.nekko.openPath(url).catch(() => {}); return; }
    setBusy(action);
    try { await runPrAction(sessionId, url, action); } finally { setBusy(null); }
  };
  const disabled = (action: 'approve' | 'close' | 'merge') => !!busy || (action === 'merge' && info.checks === 'failing');
  return <span ref={ref} className="plan-sheet-pr-actions" role="group" aria-label={`Actions for #${info.number}`}>
    <button type="button" className="plan-sheet-pr-action" data-pr-act="approve" disabled={disabled('approve')} title="Approve" onClick={(e) => void act('approve', e)}>{busy === 'approve' ? '…' : 'Approve'}</button>
    <button type="button" className="plan-sheet-pr-action" data-pr-act="close" disabled={disabled('close')} title="Decline" onClick={(e) => void act('close', e)}>{busy === 'close' ? '…' : 'Decline'}</button>
    <button type="button" className="plan-sheet-pr-action" data-pr-act="merge" disabled={disabled('merge')} title={info.checks === 'failing' ? 'Merge blocked while CI is failing' : info.stack ? 'Review stack on GitHub' : 'Merge'} onClick={(e) => void act('merge', e)}>{busy === 'merge' ? '…' : info.stack ? 'Merge on GH' : 'Merge'}</button>
  </span>;
}

function openArtifact(artifact: ChatArtifact, sessionId: string) {
  if (artifact.live) void window.nekko.openPath(artifact.live.url).catch(() => {});
  else useStore.getState().openFilePane(artifact.path, sessionId);
}

const VERIFY = {
  pending: { label: 'Check pending', tone: 'var(--ink-faint)' },
  active: { label: 'Checking', tone: 'var(--accent)' },
  passed: { label: 'Verified', tone: 'var(--success)' },
  failed: { label: 'Check failed', tone: 'var(--danger)' },
  blocked: { label: 'Check blocked', tone: 'var(--warning)' },
  unknown: { label: 'Check unknown', tone: 'var(--ink-faint)' },
};
const open = (url?: string) => { if (url) void window.nekko.openPath(url).catch(() => {}); };

/** One slim row: each failing or running check by name, the passing ones folded into a count. */
function ciChips(info: PrInfo): React.ReactNode[] {
  const items = info.checkProgress?.items ?? [];
  const order = { failing: 0, pending: 1, unknown: 2, completed: 3 };
  const loud = items.filter(c => c.state !== 'completed').sort((a, b) => order[a.state] - order[b.state]);
  const passed = items.length - loud.length;
  const base = canonicalPrUrl(info.url);
  return [
    ...loud.map((check, i) => <button key={info.url + i} type="button" className="plan-sheet-chip" data-plan-chip="ci" title={`#${info.number} · ${check.name} · ${check.state}`} onClick={() => open(safeProgressLink(check.link))}>
      <span className="plan-sheet-dot" style={{ background: check.state === 'failing' ? 'var(--danger)' : check.state === 'pending' ? 'var(--warning)' : 'var(--ink-faint)' }} />CI: {check.name}
    </button>),
    ...(passed > 0 ? [<button key={info.url + 'passed'} type="button" className="plan-sheet-chip" data-plan-chip="ci" title={`#${info.number} · CI checks`} onClick={() => open(base && base + '/checks')}>
      <span className="plan-sheet-dot" style={{ background: 'var(--success)' }} />CI: {passed} passed
    </button>] : []),
  ];
}

/**
 * A pill-shaped caret the whole plan toggles on, so the fold affordance reads
 * as a button rather than a stray glyph. "down" points to the detail about to
 * open; "up" asks it to fold back.
 */
function PlanCaret({ direction, label }: { direction: 'up' | 'down'; label: string }) {
  return <span className="plan-sheet-caret" data-dir={direction} aria-hidden title={label}>
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      {direction === 'down' ? <path d="m4 6 4 4 4-4" /> : <path d="m4 10 4-4 4 4" />}
    </svg>
  </span>;
}

/** "Pass 2": Verify sent the work back to this step. */
function Pass({ step }: { step: PlanStep }) {
  if (!step.pass || step.pass < 2) return null;
  return <span className="plan-sheet-pass" title={`Pass ${step.pass}: a later check sent the work back here`}>
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v4.5h-4.5" /></svg>Pass {step.pass}
  </span>;
}

/** A GitHub issue's glyph and hue, as GitHub draws them: open, done, or closed as not planned. */
/** A task link. A GitHub issue wears its live state; other trackers keep the tag. */
function ProjectChip({ link }: { link: ProjectLink }) {
  const issue = useIssueInfo(link.url);
  const look = issue && issueLook(issue);
  return <button type="button" className="plan-sheet-chip" data-plan-chip="project" data-issue-state={look ? look.icon : undefined}
    title={issue ? `${link.label} · ${look!.label} · ${issue.title}` : link.url} onClick={() => open(link.url)}>
    {look ? <span className="inline-flex" style={{ color: look.tone }}><GfIcon name={look.icon} className="h-3 w-3" /></span> : <TagIcon className="h-3 w-3" />}
    Task: {link.label}{look && <span className="sr-only"> ({look.label})</span>}
  </button>;
}

type Child = { id: string; title: string; running: boolean };

function SubagentChip({ child, onOpen }: { child: Child; onOpen: (id: string) => void }) {
  return <button type="button" className="plan-sheet-chip" data-plan-chip="subagent" title={`Open ${child.title}`} onClick={() => onOpen(child.id)}>
    {/* Its status leads, where the robot used to sit, rather than trailing the title. */}
    {child.running ? <span className="plan-sheet-glyph is-running" role="img" aria-label="Running"><RocketIcon className="h-3 w-3" /></span> : <span className="plan-sheet-glyph" role="img" aria-label="Done"><CheckIcon className="h-3 w-3" /></span>}
    <span className="truncate">Sub-agent: {child.title}</span>
  </button>;
}

const CARD_STATUS: Record<AgentStatus, string> = { working: 'Working', input: 'Needs you', error: 'Stopped', done: 'Done', idle: 'Idle' };
const CARD_ORDER: Record<AgentStatus, number> = { input: 0, working: 1, error: 2, idle: 3, done: 4 };

/**
 * A sub-agent's card status, the glyph the agent panel draws for it: a
 * question or approval it is waiting on, a run in flight, a failed or stopped
 * run, else done. The live detail is available in the tooltip.
 */
export function subagentCardState(child: SessionSummary, running: boolean): { status: AgentStatus; detail: string } {
  const activity = childActivity(child, running);
  const asking = activity.status === 'waiting' && /answer|approval|secret/i.test(activity.detail);
  const status: AgentStatus = asking ? 'input'
    : running ? 'working'
    : activity.status === 'failed' || activity.status === 'stopped' ? 'error'
    : 'done';
  const detail = activity.detail === NO_STATUS || (status === 'done' && activity.status !== 'completed') ? '' : activity.detail;
  return { status, detail };
}

/**
 * The chat's sub-agents as live cards along the bottom of the plan: each one's
 * status glyph, task and short model name on one line. A card
 * opens that sub-agent's chat. Those waiting on you lead, then the working ones.
 */
function SubagentCards({ children, running, onOpen }: { children: SessionSummary[]; running: Set<string>; onOpen: (id: string) => void }) {
  if (!children.length) return null;
  const cards = children
    .map(child => ({ child, ...subagentCardState(child, running.has(child.id) || !!getLiveRun(child.id) || !!child.activeRun) }))
    .sort((a, b) => CARD_ORDER[a.status] - CARD_ORDER[b.status] || b.child.createdAt - a.child.createdAt);
  return <div className="plan-sheet-agents" data-plan-subagents role="group" aria-label="Sub-agents">
    <span className="plan-sheet-agents-head" aria-hidden><GfIcon name="bots" className="h-3.5 w-3.5" />Agents</span>
    {cards.map(({ child, status, detail }) => {
      const title = child.title || 'Sub-agent';
      const model = child.modelId && shortModelName(child.modelId);
      return <button key={child.id} type="button" className="plan-sheet-agent" data-subagent-card={child.id} data-status={status}
        title={[`Open ${title}`, child.modelId, detail || CARD_STATUS[status]].filter(Boolean).join('\n')} aria-label={`${title}, ${CARD_STATUS[status]}${model ? `, ${model}` : ''}. Open sub-agent`} onClick={() => onOpen(child.id)}>
        <StatusIcon status={status} />
        <span className="plan-sheet-agent-title truncate" dir="auto">{title}</span>
        {model && <span className="plan-sheet-agent-model truncate" dir="auto">{model}</span>}
      </button>;
    })}
  </div>;
}

const FOLD_HEIGHT_MS = 150;

/** The composer's plan: flat title rows with inline chips and per-row overflow. */
const childrenOf = stableSelector((s: { sessions?: SessionSummary[] }, id) => (s.sessions ?? []).filter((c) => c.parentSessionId === id));

export function PlanSheet({ sessionId, session, streaming, prs, basePath, onOpenChild, initiallyOpen }: {
  sessionId: string;
  session: Session | null;
  streaming: boolean;
  prs: PrInfo[];
  basePath?: string;
  /** Opens a sub-agent's chat (on the wall, as a window there). */
  onOpenChild?: (id: string) => void;
  /** Start with the whole plan showing rather than folded. */
  initiallyOpen?: boolean;
}) {
  const mode = useStore(s => s.settings?.planDisplay ?? 'balanced');
  const [override, setOverride] = useState<{ mode: PlanDisplay; full: boolean; at?: string }>();
  const full = override?.mode === mode ? override.full : initiallyOpen ?? mode === 'full';
  const timeline = useRef<PlanTimelineHandle>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stopFold = useRef<() => void>(undefined);
  const setFull = (next: boolean, at?: string) => {
    const scroll = scrollRef.current;
    // Capture the visible geometry before releasing a height that is still in flight.
    timeline.current?.capture();
    stopFold.current?.();
    if (!next && scroll?.animate && !reducedMotionQuery().matches) {
      const from = scroll.getBoundingClientRect().height;
      scroll.style.height = `${from}px`;
      let animation: Animation | undefined;
      const stop = () => {
        animation?.cancel();
        scroll.style.height = '';
        stopFold.current = undefined;
      };
      stopFold.current = stop;
      timeline.current?.afterTurn(() => {
        if (stopFold.current !== stop) return;
        // Release the lock and measure the folded layout, in the same frame.
        scroll.style.height = '';
        const to = scroll.getBoundingClientRect().height;
        stopFold.current = undefined;
        if (from <= to) return;
        animation = scroll.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: FOLD_HEIGHT_MS, easing: PLAN_FOLD_EASING });
        stopFold.current = stop;
        void animation.finished.then(() => { if (stopFold.current === stop) stop(); }, () => {});
      });
    }
    setOverride({ mode, full: next, at });
  };
  // These chips are pull requests, so the condition holds wherever they would draw.
  const prsShown = useShown('pr-status', { pr: true });
  const childSessions = useStore((s) => childrenOf(s, sessionId));
  const providers = useStore((s) => s.providers);
  // Sub-agent state moves the global version; this chat's own streamed tools and text come from its own subscription.
  useLiveRunsVersion();
  const live = useLiveRun(sessionId);
  // Mid-turn, the saved `messages` don't yet show tool calls from the in-flight
  // reply. Fold the live tools in as a synthetic trailing assistant message so a
  // Claude Agent chat's TodoWrite plan updates while the agent is still writing
  // it, not only when the turn ends. The real server-side `agentPlan` already
  // updates per call via `session_meta`.
  const planSession = useMemo(() => {
    if (!session || !live?.tools.length) return session;
    const synth: ChatMessage = {
      id: '__live__',
      role: 'assistant',
      content: live.text,
      toolCalls: live.tools,
      createdAt: live.startedAt,
    };
    // Treat each live tool call as succeeded so `claudeCodeOwnPlan` can read it:
    // results stream to the renderer but are kept inside `liveRun.blocks`, not
    // inside the saved `toolResult` field the plan reader looks at.
    const synthResults: ChatMessage[] = live.tools.map((call, i) => ({
      id: '__live_r_' + i,
      role: 'user',
      content: '',
      toolResult: { toolCallId: call.id, output: '', isError: false },
      createdAt: live.startedAt + i,
    }));
    return { ...session, messages: [...(session.messages ?? []), synth, ...synthResults] };
    // `live` is replaced on every repaint of this chat's run, so the memo follows its tools.
  }, [session, live]);
  const messages = planSession?.messages;
  const plan = useMemo(() => sheetPlan(planSession, providers) ?? [], [planSession, providers]);
  // Keep the published order and each report on its own step. Related results
  // still share that step's disclosure, without a synthetic phase wrapper.
  const links = useMemo(() => planStepLinks(messages ?? [], plan, basePath, childSessions),
    [messages, plan, basePath, childSessions]);
  const visible = plan.length > 0 && mode !== 'hidden';
  useLayoutEffect(() => () => stopFold.current?.(), [mode, sessionId, visible]);
  if (!visible) return null;
  const running = new Set(runningSessionIds());
  const childById = new Map(childSessions.map((c): [string, Child] => [c.id, { id: c.id, title: c.title || 'Sub-agent', running: running.has(c.id) || !!getLiveRun(c.id) || !!c.activeRun }]));
  const openChild = onOpenChild ?? ((id: string) => useStore.getState().openChatPane(id));
  const progress = planProgress(plan);
  // An active step is not tied to token streaming. Only an explicit
  // interruption pauses it; a resumed live run takes precedence over history.
  const paused = !streaming && !getLiveRun(sessionId) && !session?.activeRun && lastReplyInterrupted(messages ?? []);
  const current = plan.find(step => step.status === 'active') ?? plan.find(step => step.status === 'pending') ?? plan[plan.length - 1];
  const prInfo = new Map(prs.map(pr => [pr.url, pr]));
  // CI belongs under verification: the last step the agent publishes a check
  // for, else the step that opened the PR, else whatever is running now.
  const checker = plan.filter(step => step.verification).pop()?.id;
  const ci = new Map<string, PrInfo[]>();
  for (const pr of prsShown ? prs : []) {
    if (pr.state !== 'open' || !pr.checkProgress?.items.length) continue;
    const id = checker ?? [...links].find(([, own]) => own.prs.includes(pr.url))?.[0] ?? current?.id;
    if (id) ci.set(id, [...(ci.get(id) ?? []), pr]);
  }
  const prChip = (url: string) => {
    const info = prInfo.get(url);
    const status = prStatus(info ?? null);
    const { text, tone } = prChipLabel(url, info);
    return <span key={url} className="plan-sheet-pr" data-plan-pr={info?.number ?? 'unknown'} onPointerEnter={e => placePrActions(e.currentTarget)} onFocusCapture={e => placePrActions(e.currentTarget)}>
      <button type="button" className="plan-sheet-chip" data-plan-chip="pr" data-pr-status={status} title={info?.title ?? url} onClick={() => open(url)}>
        <span className="inline-flex" style={{ color: tone }}><PrStatusIcon status={status} className="h-3 w-3" /></span>{text}
      </button>
      <PrHoverActions url={url} info={info} sessionId={sessionId} />
    </span>;
  };
  const artifactChip = (artifact: ChatArtifact) => <button key={artifact.path} type="button" className="plan-sheet-chip" data-plan-chip="link" title={artifact.path} onClick={() => openArtifact(artifact, sessionId)}>{artifact.live ? 'Preview: ' + artifact.live.host + artifact.live.route : 'File: ' + artifact.filename}</button>;
  const kids = (own?: PlanStepLinks) => (own?.subagents ?? []).map(id => childById.get(id)).filter((c): c is Child => !!c);
  const renderRow = (step: PlanStep) => {
    const own = links.get(step.id);
    const checks = ci.get(step.id) ?? [];
    const stepKids = kids(own);
    const summary = !full && step === current;
    const projects = summary && !own?.projects.length ? links.get(plan[0].id)?.projects : own?.projects;
    const rowPrs = summary && !own?.prs.length ? [...links.values()].flatMap(l => l.prs).slice(-1) : own?.prs;
    const chips = [
      ...(projects ?? []).map(link => <ProjectChip key={link.url} link={link} />),
      ...stepKids.map(child => <SubagentChip key={child.id} child={child} onOpen={openChild} />),
      ...(prsShown ? rowPrs ?? [] : []).map(prChip),
      ...checks.flatMap(ciChips),
      ...(own?.artifacts ?? []).map(artifactChip),
    ];
    const squeezed = step.status === 'done' || step.status === 'skipped';
    return <li key={step.id} className="plan-sheet-step" data-plan-step={squeezed ? 'done' : step.status} data-plan-step-id={step.id}>
      <StepMark step={step} paused={paused} dot={full} />
      <div className="min-w-0" data-tl-text><PlanRow chips={chips} title={<span className="plan-sheet-line">
        <span className={`min-w-0 truncate ${squeezed ? 'text-ink-soft' : 'text-ink'}${step.status === 'skipped' ? ' line-through' : ''}`} title={step.title}>{step.title}</span>
        <Pass step={step} />
      </span>} /></div>
    </li>;
  };
  return <div className="plan-sheet-dock"><div className="plan-sheet" data-plan-sheet data-folded={!full || undefined} aria-label="Agent plan">
    <div className="plan-sheet-head">
      <button type="button" className="plan-sheet-toggle" onClick={() => setFull(!full)} aria-expanded={full} title={full ? 'Fold the plan' : 'Show the whole plan'}>
        <span className="font-semibold text-ink-soft">Plan</span>
        <span className="plan-sheet-progress">
          <span className="tabular-nums">{progress.done + progress.skipped} of {progress.total} done</span>
          <PlanCaret direction={full ? 'up' : 'down'} label={full ? 'Fold the plan' : 'Show the whole plan'} />
        </span>
      </button>
      <label className="plan-config" title="Configure plan display"><SlidersIcon className="h-3 w-3" />
        <select aria-label="Configure plan display" value={mode} onChange={e => { setOverride(undefined); void saveSettings({ planDisplay: e.target.value as PlanDisplay }); }}>
          {PLAN_DISPLAYS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </div>
    <div ref={scrollRef} className="plan-sheet-scroll">
      <PlanTimeline ref={timeline} steps={plan} vertical={full} focusId={override?.at}
        renderMark={step => <StepMark step={step} paused={paused} still />}
        renderRow={renderRow}
        describe={(step): StepDetail => { const { status, detail } = stepDetail(step, paused); return { status, detail }; }}
        onPick={id => setFull(true, id)} />
      {/* Folded, the step being worked stays readable under the dots, with its PRs and links. */}
      {!full && mode !== 'one' && current && <ol className="plan-sheet-steps plan-sheet-current" data-plan-current>{renderRow(current)}</ol>}
    </div>
    <SubagentCards children={childSessions} running={running} onOpen={openChild} />
  </div></div>;
}
