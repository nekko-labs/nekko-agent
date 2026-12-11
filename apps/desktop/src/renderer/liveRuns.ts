import { rememberConnectivityNotice } from './components/ConnectivityNotices.js';
/**
 * Every running turn, folded and kept alive for as long as the host is running
 * it, not for as long as somebody is looking at it.
 *
 * The chat pane used to be the only thing subscribed to the agent event stream,
 * which made watching a run a precondition for recording it. Workspaces render
 * only the active one, so switching tabs unmounted the pane, dropped its
 * listener, and threw away the partial reply, the tool list and the elapsed
 * clock. Coming back mounted a fresh pane with empty state, which is why the
 * run looked paused until the next event repainted it a second or two later.
 * Nothing was ever actually paused: the host streams to a channel nobody was
 * holding, so the tokens emitted while you were away were simply lost.
 *
 * So the subscription moves here: one listener for the whole app, started at
 * launch, that folds every session's events whether or not a pane exists. A
 * pane becomes a *view* of this, and mounting one replays what it missed.
 *
 * Deliberately outside React and outside the zustand store. Tokens arrive dozens
 * of times a second and every one of them would be a store write, re-rendering
 * every subscriber in the app; instead the state lives in a plain Map and
 * components subscribe to the sessions they care about on an animation-frame
 * cadence. `useLiveRun` below is the whole public surface for a component.
 *
 * This is also the only place streamed text is accumulated. A chat pane used to
 * keep a second copy, flushed into React state on its own 50 ms timer, which
 * meant two re-renders per frame for the same tokens; the pane now reads the
 * run from here like everything else does.
 */

import { useCallback, useSyncExternalStore } from 'react';
import type { AgentEvent, AgentReplay, ChatMessage, ReplySource, ToolCall } from '@nekko-agent/shared';
import { askReply, type Activity } from './components/agent-console/transcript.js';
import { accumulateDecodeMs, describeLiveActivity, emptyLiveActivity, isPrInteractionCall, isSourceTool, mergeSources, reduceLiveActivity, sourcesOf, type LiveActivity } from '@nekko-agent/shared';
import { reportAgentWorking } from './workingAgents.js';

/** A text block's `startedAt` is when its first words came in, for the swipe-left times. */
export type LiveBlock = { kind: 'text'; text: string; startedAt?: number } | { kind: 'activity'; items: Activity[] } | { kind: 'pr'; toolCallId: string }
  | { kind: 'ask-reply'; toolCallId: string; message: ChatMessage };

/** One session's in-flight turn, as much of it as a pane needs to redraw. */
export interface LiveRun {
  sessionId: string;
  /** Saved tail before a user-initiated resume; never hide this work. */
  transcriptThroughId?: string;
  /** Progress text and working steps in the order they arrive. */
  blocks: LiveBlock[];
  /** The assistant text streamed so far this turn. */
  text: string;
  /** Reasoning streamed so far this turn. */
  reasoning: string;
  /** Tool calls made this turn, in order. */
  tools: ToolCall[];
  /** The pages this turn fetched or found by searching, for the reply's Sources row (#4677). */
  sources?: ReplySource[];
  /** Only attributable PR calls/results, stable while text streams. Large outputs wait for saved history. */
  prMessages?: Pick<ChatMessage, 'role' | 'toolCalls' | 'toolResult'>[];
  /** When the turn started, for the elapsed clock. */
  startedAt: number;
  /** Output tokens and decode time, summed across the turn's steps. */
  outputTokens: number;
  decodeMs: number;
  inputTokens: number;
  /** Current call only: excludes prompt latency, tool waits and retry backoff. */
  generation?: { chars: number; startedAt: number; lastAt: number };
  /** Milliseconds of reasoning, once a thought has been closed out by text. */
  reasoningMs: number;
  /** Set while reasoning is streaming, so the pane can show the thinking dot. */
  reasoningStartedAt: number;
  /** The folded step rail, shared with the Agent board's cards. */
  activity: LiveActivity;
  /**
   * Where the current model call started: the blocks, text and reasoning as
   * they stood at the last step boundary. A `retry` event rolls back to it,
   * since the failed call's output is regenerated rather than kept.
   */
  stepMark: { blocks: LiveBlock[]; text: string; reasoning: string };
  /** What Claude Code last said it is doing while quiet, until output arrives. */
  phase?: 'launching' | 'hooks' | 'requesting' | 'thinking' | 'finishing';
  /** The retry the loop is waiting out, until the next event arrives. */
  retrying?: { attempt: number; maxAttempts: number; delayMs: number; reason: string; at: number };
}

import { foldSubagentActivity, startSubagentActivity, stopSubagentActivity, resetSubagentActivity, resetSubagentActivityFor, seedSubagentWaits, subagentActivitySignature } from './subagentActivity.js';

const runs = new Map<string, LiveRun>();
/**
 * Runs that just ended, kept until the pane showing them has the persisted
 * transcript in hand (see `takeFinishedRun`), so the end of a reply never
 * blinks out and back in. Not visible to anything that asks what is running.
 */
const finished = new Map<string, LiveRun>();
const FINISHED_MAX = 8;

/**
 * Cap on a live buffer's length. The engine cuts a looping model off (see
 * runaway.ts), so this is the second line of defence: the renderer never holds
 * an unbounded string. Past the cap the head is dropped back to three quarters
 * of it, at a paragraph break where there is one, so the retained tail (the
 * part still being written) stays put for thousands of tokens instead of
 * shifting under every one, which keeps its finished blocks memoized.
 */
export const LIVE_STREAM_MAX = 40_000;

export function clampLive(s: string): string {
  if (s.length <= LIVE_STREAM_MAX) return s;
  let cut = s.length - Math.floor(LIVE_STREAM_MAX * 0.75);
  const para = s.indexOf('\n\n', cut);
  if (para >= 0 && para - cut < 2_000) cut = para + 2;
  return `…\n${s.slice(cut)}`;
}
/** Per-session subscriber sets, so a pane only wakes for its own chat. */
const listeners = new Map<string, Set<() => void>>();
/** Subscribers that want to know when the set of runs or a sub-agent's status changes (the sub-agent rail). */
const globalListeners = new Set<() => void>();

/**
 * Snapshots handed to React. `useSyncExternalStore` compares by identity and
 * re-renders whenever the reference changes, so a run is replaced wholesale on
 * each repaint and the map below caches the current object per session.
 */
let version = 0;
/** What `version` last counted: the running chats and every sub-agent's status and waits. */
let structure = '';

/** The running chats plus every sub-agent's status and waits, as one string. */
function structureSignature(): string {
  return `${[...runs.keys()].sort().join(',')}#${subagentActivitySignature()}`;
}

function emptyRun(sessionId: string, now: number): LiveRun {
  return {
    sessionId,
    blocks: [],
    text: '',
    reasoning: '',
    tools: [],
    startedAt: now,
    outputTokens: 0,
    decodeMs: 0,
    inputTokens: 0,
    reasoningMs: 0,
    reasoningStartedAt: 0,
    activity: emptyLiveActivity(now),
    stepMark: { blocks: [], text: '', reasoning: '' },
  };
}

/** Seed a resumed run before its first event, keeping its saved transcript visible. */
export function beginResumedRun(sessionId: string, transcriptThroughId?: string): void {
  startSubagentActivity(sessionId);
  finished.delete(sessionId);
  runs.set(sessionId, { ...emptyRun(sessionId, Date.now()), transcriptThroughId });
  lastEventAt.set(sessionId, Date.now());
  markDirty(sessionId);
}

/** When each run last heard from the engine, for `reconcileRunning`. */
const lastEventAt = new Map<string, number>();
/** When a running chat's turn last said anything, for "Last activity". */
export const lastHeardAt = (sessionId: string): number | undefined => lastEventAt.get(sessionId);
/** Runs the engine has listed as running at least once. */
const confirmed = new Set<string>();
/** Runs the engine left out of its last running list (one miss is not enough). */
const missing = new Set<string>();
/**
 * A run the engine has not mentioned for this long, and does not list, is
 * over even if it was never confirmed: past a worktree setup's 15-minute limit.
 */
export const UNCONFIRMED_RUN_MAX_MS = 20 * 60_000;
const orphanListeners = new Set<(sessionId: string) => void>();

/** End a session's run here, as a `done` or `error` would. */
function retireRun(id: string): void {
  // Here and not only in the pane: a reply can end with no pane open to hear it.
  reportAgentWorking(id, false);
  const ended = runs.get(id);
  runs.delete(id);
  lastEventAt.delete(id);
  confirmed.delete(id);
  missing.delete(id);
  if (ended) {
    finished.delete(id);
    finished.set(id, ended);
    while (finished.size > FINISHED_MAX) finished.delete(finished.keys().next().value!);
  }
  markDirty(id);
}

/**
 * Drop runs the engine no longer has. A run only ends here on `done` or
 * `error`, and an engine that dies mid-turn (an out-of-memory abort, a crash, a
 * restart) never sends either: its replacement marks the reply interrupted on
 * disk, but the chat kept saying "Thinking" until the app was reloaded.
 *
 * `running` is the engine's list, asked for at `askedAt`. A run is ended when
 * it was confirmed running before and is now missing twice in a row, or was
 * never confirmed and has been silent past `UNCONFIRMED_RUN_MAX_MS`. A run that
 * heard an event after the list was asked for is left alone. Returns the
 * sessions it ended.
 *
 * `afterGap`: the engine said it dropped events this window had not read
 * (`daemon:lagged`, #2269), so a run's `done` may be among them. Then a run
 * missing from the list, and silent since it was asked for, is over at once.
 */
export function reconcileRunning(running: readonly string[], askedAt: number, afterGap = false): string[] {
  const listed = new Set(running);
  const ended: string[] = [];
  for (const id of [...runs.keys()]) {
    const heard = lastEventAt.get(id) ?? runs.get(id)!.startedAt;
    if (listed.has(id) || heard >= askedAt) {
      if (listed.has(id)) confirmed.add(id);
      missing.delete(id);
      continue;
    }
    const over = afterGap || (confirmed.has(id) ? missing.has(id) : askedAt - heard >= UNCONFIRMED_RUN_MAX_MS);
    if (!over) {
      if (confirmed.has(id)) missing.add(id);
      continue;
    }
    retireRun(id);
    ended.push(id);
  }
  for (const id of ended) for (const fn of orphanListeners) fn(id);
  return ended;
}

/**
 * A call failed because the engine went away mid-call (the engine socket's
 * wording, preload/engine-socket.ts). A turn it was running is ended by
 * `reconcileRunning` once the engine is back, not by the caller.
 */
export function engineLost(message: string): boolean {
  return /the engine (?:restarted|stopped responding) before it answered/.test(message);
}

/** Hear a run `reconcileRunning` ended because the engine no longer has it. */
export function onRunOrphaned(fn: (sessionId: string) => void): () => void {
  orphanListeners.add(fn);
  return () => { orphanListeners.delete(fn); };
}

/** How often the running list is checked while any run is live. */
export const RECONCILE_EVERY_MS = 30_000;

/**
 * Sessions whose next repaint is still pending.
 *
 * Coalescing to one frame is what keeps a fast local model from re-rendering
 * the transcript per token: the run is mutated immediately (so a pane mounting
 * mid-frame reads current state) and subscribers are told at most 60 times a
 * second.
 */
const dirty = new Set<string>();
let frame: number | null = null;

function markDirty(sessionId: string): void {
  dirty.add(sessionId);
  if (frame != null) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    const wake = [...dirty];
    dirty.clear();
    for (const id of wake) for (const fn of listeners.get(id) ?? []) fn();
    // The global version moves only when a run starts or ends or a sub-agent's
    // status or wait changes. Streamed tokens do not: they have their own
    // per-chat subscription, and waking every rail on every frame of every chat
    // re-rendered them all at frame rate.
    const next = structureSignature();
    if (next === structure) return;
    structure = next;
    version++;
    for (const fn of globalListeners) fn();
  });
}

/**
 * Events that mean a turn is actually producing something, so may open a run.
 * Usage only enriches an existing run: Claude Code can send it after an error.
 */
const STARTS_RUN = new Set<AgentEvent['type']>([
  'text',
  'reasoning',
  'tool_call',
  'tool_result',
  'tool_approval_required',
  'question',
  'secret_request',
  'image_status',
  // A first call that fails before its first token is still a turn in flight,
  // and the rail should say it is being retried rather than nothing at all.
  'retry',
  // Claude Code may compact before the turn's first call, when the context is already full.
  'claude_code_compacting',
  // Only sent inside a turn, and before its first token: the wait it names is the turn starting.
  'claude_code_phase',
]);

/**
 * Fold one event into its session's run.
 *
 * Exported for the tests: the interesting behaviour is that a turn accumulates
 * across events and is dropped on `done`/`error`, and that is provable without
 * a DOM or an IPC bridge.
 */
export function applyEvent(event: AgentEvent, now = Date.now()): void {
  if (event.type === 'session_meta' && event.connectivityNotice) rememberConnectivityNotice(event.sessionId, event.connectivityNotice);
  const id = event.sessionId;
  if (!runs.has(id) && STARTS_RUN.has(event.type)) startSubagentActivity(id);
  foldSubagentActivity(event, now);
  if (runs.has(id) || STARTS_RUN.has(event.type)) lastEventAt.set(id, now);

  // The rail folds first, so a card repainted this frame is never a step behind.
  const folded = reduceLiveActivity(runs.get(id)?.activity, event, now);

  if (event.type === 'done' || event.type === 'error') {
    retireRun(id);
    return;
  }

  // Bookkeeping events never start a run. `session_meta` in particular lands
  // *after* `done` (the auto-title is generated once the first turn is over),
  // and folding it in used to resurrect an empty run that nothing would ever
  // end: the chat sat on "Starting" with its clock climbing for hours.
  if (!runs.has(id) && !STARTS_RUN.has(event.type)) return;

  const prev = runs.get(id) ?? emptyRun(id, now);
  if (!runs.has(id)) finished.delete(id);
  const next: LiveRun = { ...prev, activity: folded ?? prev.activity };
  if (event.type === 'retry') {
    // Roll the live reply back to the last step boundary: what the failed
    // call streamed is being regenerated, and showing it twice would read as
    // the model repeating itself.
    next.blocks = prev.stepMark.blocks;
    next.text = prev.stepMark.text;
    next.reasoning = prev.stepMark.reasoning;
    next.reasoningStartedAt = 0;
    next.generation = undefined;
    next.retrying = { attempt: event.attempt, maxAttempts: event.maxAttempts, delayMs: event.delayMs, reason: event.reason, at: now };
    runs.set(id, next);
    markDirty(id);
    return;
  }
  if (prev.retrying && (event.type === 'text' || event.type === 'reasoning' || event.type === 'tool_call')) next.retrying = undefined;
  if ((event.type === 'text' || event.type === 'reasoning') && event.delta) {
    const generation = prev.generation;
    next.generation = { chars: (generation?.chars ?? 0) + event.delta.length, startedAt: generation?.startedAt ?? now, lastAt: now };
  }
  if (event.type === 'claude_code_phase') next.phase = event.phase;
  // The answer is whole: it is no longer being written.
  if (event.type === 'claude_code_phase' && event.phase === 'finishing') next.generation = undefined;
  else if (['text', 'reasoning', 'tool_call', 'tool_result'].includes(event.type)) next.phase = undefined;
  const last = prev.blocks[prev.blocks.length - 1];
  if (event.type === 'text') {
    const block: LiveBlock = { kind: 'text', text: clampLive((last?.kind === 'text' ? last.text : '') + event.delta), startedAt: last?.kind === 'text' ? last.startedAt : now };
    next.blocks = last?.kind === 'text' ? [...prev.blocks.slice(0, -1), block] : [...prev.blocks, block];
  } else if (event.type === 'reasoning' || event.type === 'tool_call') {
    const items = last?.kind === 'activity' ? last.items : [];
    const tail = items[items.length - 1];
    const item: Activity = event.type === 'tool_call'
      ? { kind: 'tool', call: event.call, startedAt: now }
      : { kind: 'reasoning', text: clampLive((tail?.kind === 'reasoning' ? tail.text : '') + event.delta), duration: null };
    const merged = event.type === 'reasoning' && tail?.kind === 'reasoning' ? [...items.slice(0, -1), item] : [...items, item];
    const block: LiveBlock = { kind: 'activity', items: merged };
    next.blocks = last?.kind === 'activity' ? [...prev.blocks.slice(0, -1), block] : [...prev.blocks, block];
  }

  switch (event.type) {
    case 'text':
      // Text closes out whatever was being thought, which is what makes the
      // "Thought for Ns" duration a measurement rather than a guess.
      if (next.reasoningStartedAt) {
        next.reasoningMs += now - next.reasoningStartedAt;
        next.reasoningStartedAt = 0;
      }
      next.text = clampLive(prev.text + event.delta);
      break;
    case 'reasoning':
      if (!next.reasoningStartedAt) next.reasoningStartedAt = now;
      next.reasoning = clampLive(prev.reasoning + event.delta);
      break;
    case 'tool_call':
      next.generation = undefined;
      if (next.reasoningStartedAt) {
        next.reasoningMs += now - next.reasoningStartedAt;
        next.reasoningStartedAt = 0;
      }
      next.tools = [...prev.tools, event.call];
      if (isSourceTool(event.call.name)) next.sources = mergeSources(prev.sources ?? [], sourcesOf(event.call));
      if (isPrInteractionCall(event.call)) next.prMessages = [...(prev.prMessages ?? []), { role: 'assistant', toolCalls: [event.call] }];
      break;
    case 'usage':
      next.generation = undefined;
      next.outputTokens = prev.outputTokens + event.outputTokens;
      next.inputTokens = prev.inputTokens + event.inputTokens;
      next.decodeMs = accumulateDecodeMs(prev.decodeMs, event.outputTokens, event.outputMs);
      break;
    case 'tool_result': {
      // A search names its pages in its result (#4677).
      const searched = !event.result.isError && prev.tools.find((c) => c.id === event.result.toolCallId);
      if (searched && isSourceTool(searched.name)) next.sources = mergeSources(prev.sources ?? [], sourcesOf(searched, event.result.output));
    }
      next.blocks = next.blocks.map((b) => b.kind !== 'activity' ? b : {
        ...b,
        items: b.items.map((it) => it.kind === 'tool' && it.call.id === event.result.toolCallId && it.endedAt === undefined ? { ...it, endedAt: now, ...(event.result.isError ? { failed: true, result: { ...event.result, images: undefined, output: clampLive(event.result.output) } } : {}) } : it),
      });
      if (!event.result.isError && event.result.output.length <= LIVE_STREAM_MAX
        && prev.prMessages?.some((m) => m.toolCalls?.some((call) => call.id === event.result.toolCallId))
        && !prev.prMessages.some((m) => m.toolResult?.toolCallId === event.result.toolCallId)) {
        next.prMessages = [...prev.prMessages, { role: 'tool', toolResult: event.result }];
        next.blocks = [...next.blocks, { kind: 'pr', toolCallId: event.result.toolCallId }];
      }
      // Saved history is hidden under this live turn until it settles. Project
      // answers here too, using the exact same parser and no model-history write.
      if (!prev.blocks.some((b) => b.kind === 'ask-reply' && b.toolCallId === event.result.toolCallId)) {
        const call = prev.tools.find((c) => c.id === event.result.toolCallId);
        const reply = call && askReply(call, { id: `live_ask_${call.id}`, role: 'tool', content: '', createdAt: now, toolResult: event.result });
        if (reply) next.blocks = [...next.blocks, { kind: 'ask-reply', toolCallId: call!.id, message: reply }];
      }
      // A step boundary: the next model call starts from here.
      next.stepMark = { blocks: next.blocks, text: next.text, reasoning: next.reasoning };
      break;
    default:
      // Approvals and questions are pending-input state, owned by the host and
      // read back from it; recording them here would duplicate that.
      break;
  }

  runs.set(id, next);
  markDirty(id);
}

/**
 * A running turn's events so far, sent when this window starts showing a chat
 * mid-turn (agentSubscription.ts): until then it had only the turn's summary
 * events, so the run is rebuilt from the replay, at the times the events
 * happened, replacing what was folded from the summaries. The engine sends it
 * in order with the live events (only while the turn runs), so it is never
 * older than a `done` already folded here.
 */
export function applyReplay(replay: AgentReplay): void {
  const id = replay.sessionId;
  const events = replay.events ?? [];
  if (!events.length) return;
  const keepStart = runs.get(id)?.startedAt;
  const transcriptThroughId = runs.get(id)?.transcriptThroughId;
  runs.delete(id);
  resetSubagentActivityFor(id);
  events.forEach((e, i) => applyEvent({ ...e, sessionId: id } as AgentEvent, replay.at?.[i] ?? Date.now()));
  const replayed = runs.get(id);
  if (replayed && transcriptThroughId) runs.set(id, { ...replayed, transcriptThroughId });
  const run = runs.get(id);
  if (run && keepStart !== undefined && keepStart < run.startedAt) runs.set(id, { ...run, startedAt: keepStart });
  markDirty(id);
}

/** Start folding events for the whole app. Called once, at launch. */
export function startLiveRuns(): () => void {
  const offEvents = window.nekko.onAgentEvent((e: AgentEvent) => applyEvent(e));
  const offReplay = window.nekko.onAgentReplay?.((r) => applyReplay(r));
  // Waits already open at launch: their events went out before this window
  // listened, and a sub-agent's must still show on its parent chat (#3270).
  window.nekko.pendingInput?.().then((pending) => {
    seedSubagentWaits(pending);
    for (const id of Object.keys(pending)) markDirty(id);
  }).catch(() => {});
  // Events were dropped: the running turns come again as replays, and a turn
  // that ended in the gap is ended here now rather than a minute later (#2269).
  const offLag = window.nekko.onEngineLagged?.(() => {
    if (!runs.size) return;
    const askedAt = Date.now();
    window.nekko.runningSessions().then((ids) => reconcileRunning(ids, askedAt, true)).catch(() => {});
  });
  // Only while something runs: an idle app asks the engine nothing.
  const reconcile = setInterval(() => {
    if (!runs.size) return;
    const askedAt = Date.now();
    window.nekko.runningSessions().then((ids) => reconcileRunning(ids, askedAt)).catch(() => {});
  }, RECONCILE_EVERY_MS);
  return () => { offEvents(); offReplay?.(); offLag?.(); clearInterval(reconcile); };
}

/** The run in flight for a session, or undefined when it is idle. */
export function getLiveRun(sessionId: string): LiveRun | undefined {
  return runs.get(sessionId);
}

/**
 * The run that just ended for a session, handed over once. The pane that was
 * showing it keeps it on screen until the persisted reply replaces it.
 */
export function takeFinishedRun(sessionId: string): LiveRun | undefined {
  const run = finished.get(sessionId);
  finished.delete(sessionId);
  return run;
}

/**
 * Pin a running turn to the last saved message before its own
 * (`activeRun.afterMessageId`), once. A turn nobody sent (a Claude Code
 * wake-up) has no prompt of its own to stop the transcript at, and the
 * finished run keeps the pin, so the boundary holds until its reply is saved.
 */
export function anchorLiveRun(sessionId: string, transcriptThroughId: string): void {
  const run = runs.get(sessionId);
  if (!run || run.transcriptThroughId) return;
  runs.set(sessionId, { ...run, transcriptThroughId });
  markDirty(sessionId);
}

/** Every session with a turn in flight. */
export function runningSessionIds(): string[] {
  return [...runs.keys()];
}

/**
 * Drop a session's run.
 *
 * The pane calls this when it has folded the finished turn into the persisted
 * transcript, so the live copy and the stored copy are never both on screen.
 */
export function clearLiveRun(sessionId: string): void {
  if (!runs.has(sessionId)) return;
  stopSubagentActivity(sessionId);
  runs.delete(sessionId);
  markDirty(sessionId);
}

function subscribeTo(sessionId: string, fn: () => void): () => void {
  let set = listeners.get(sessionId);
  if (!set) listeners.set(sessionId, (set = new Set()));
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (set!.size === 0) listeners.delete(sessionId);
  };
}

/**
 * Subscribe a component to one session's live run.
 *
 * Returns `undefined` while that chat is idle, which is the signal to render
 * the stored transcript instead.
 */
export function useLiveRun(sessionId: string, paused = false): LiveRun | undefined {
  // A hidden pane stops listening; it reads the current run again the moment
  // it is shown, since the snapshot is always the live map's entry.
  const subscribe = useCallback(
    (fn: () => void) => (paused ? () => {} : subscribeTo(sessionId, fn)),
    [sessionId, paused],
  );
  return useSyncExternalStore(subscribe, () => runs.get(sessionId), () => runs.get(sessionId));
}

/**
 * Subscribe to the set of running sessions, as a version counter. It moves
 * when a run starts or ends or a sub-agent's status changes, not per token.
 *
 * The sub-agent rail needs to repaint when any of several children moves, and
 * the children change as they are spawned; watching the counter is simpler than
 * juggling a subscription per child id.
 */
export function useLiveRunsVersion(): number {
  return useSyncExternalStore((fn) => {
    globalListeners.add(fn);
    return () => globalListeners.delete(fn);
  }, () => version, () => 0);
}

/** Stable membership snapshot: token updates do not change quota polling cadence. */
export function runningSessionsSnapshot(): string {
  return JSON.stringify([...runs.keys()].sort());
}

export function useRunningSessionsSnapshot(): string {
  return useSyncExternalStore((fn) => {
    globalListeners.add(fn);
    return () => globalListeners.delete(fn);
  }, runningSessionsSnapshot, () => '[]');
}

/** What a session is doing right now, in a few words. Empty when idle. */
export function describeRun(sessionId: string): string {
  return describeLiveActivity(runs.get(sessionId)?.activity);
}

/** Reset everything. Tests only. */
export function __resetLiveRuns(): void {
  structure = '';
  resetSubagentActivity();
  runs.clear();
  finished.clear();
  lastEventAt.clear();
  confirmed.clear();
  missing.clear();
  orphanListeners.clear();
  listeners.clear();
  globalListeners.clear();
  dirty.clear();
  if (frame != null) cancelAnimationFrame(frame);
  frame = null;
}
