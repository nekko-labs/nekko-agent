import { useEffect, useRef, useState } from 'react';
import type { BackgroundItem, SessionSummary } from '@nekko-agent/shared';
import { afterPaint } from '../afterPaint.js';
import { getLiveRun, useLiveRunsVersion } from '../liveRuns.js';
import { useStore } from '../store.js';
import { childActivity } from '../subagentActivity.js';
import { StatusIcon } from './WorkspaceCard.js';

/**
 * How many background tasks (shell commands, watches, workflows) a Claude Agent
 * chat's Claude Code still runs: read once when the chat opens, then kept
 * current by `claude_code_background` events.
 */
export function useClaudeBackgroundTasks(sessionId: string): number {
  const [tasks, setTasks] = useState(0);
  useEffect(() => {
    let live = true;
    setTasks(0);
    // Every chat pane asks: wait for the frame that shows it (#1998).
    const cancel = afterPaint(() => {
      window.nekko.claudeBackgroundTasks?.()
        .then((all) => { if (live) setTasks(all?.[sessionId] ?? 0); })
        .catch(() => {});
    });
    const off = window.nekko.onAgentEvent((e) => {
      if (e.type === 'claude_code_background' && e.sessionId === sessionId) setTasks(e.tasks);
    });
    return () => { live = false; cancel(); off(); };
  }, [sessionId]);
  return tasks;
}

/** Structured background work items, with terminal items lingering 3 s after removal. */
export function useClaudeBackgroundItems(sessionId: string): BackgroundItem[] {
  const [items, setItems] = useState<BackgroundItem[]>([]);
  const lingerTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const prevItems = useRef<BackgroundItem[]>([]);

  useEffect(() => {
    setItems([]);
    prevItems.current = [];
    for (const t of lingerTimers.current.values()) clearTimeout(t);
    lingerTimers.current.clear();

    return window.nekko.onAgentEvent((e) => {
      if (e.type !== 'claude_code_background' || e.sessionId !== sessionId) return;
      const incoming = e.items ?? [];
      const incomingIds = new Set(incoming.map((i) => i.id));

      // Start linger timer for terminal items leaving the list.
      for (const item of prevItems.current) {
        if (!incomingIds.has(item.id) && isTerminal(item.status) && !lingerTimers.current.has(item.id)) {
          const captured = item;
          const t = setTimeout(() => {
            setItems((prev) => prev.filter((i) => i.id !== captured.id));
            lingerTimers.current.delete(captured.id);
          }, 3000);
          lingerTimers.current.set(item.id, t);
        }
      }
      // Cancel timers for items that reappeared.
      for (const item of incoming) {
        const t = lingerTimers.current.get(item.id);
        if (t !== undefined) { clearTimeout(t); lingerTimers.current.delete(item.id); }
      }

      prevItems.current = incoming;
      setItems((prev) => {
        const lingeringIds = new Set(lingerTimers.current.keys());
        const lingering = prev.filter((i) => lingeringIds.has(i.id));
        return [...incoming, ...lingering];
      });
    });
  }, [sessionId]);

  return items;
}

/** @deprecated Use useClaudeBackgroundItems */
export function useClaudeBackgroundNames(sessionId: string): string[] {
  return useClaudeBackgroundItems(sessionId).map((i) => i.name);
}

export function claudeBackgroundLabel(tasks: number): string {
  return `Claude Code is still running ${tasks} background ${tasks === 1 ? 'task' : 'tasks'}`;
}

/** A sub-agent still at work, as the chat that started it lists it. */
export interface WorkingSubagent { id: string; title: string; detail: string }

/** Human-readable kind label for a background item, shown as the row detail. */
function kindLabel(kind: BackgroundItem['kind']): string {
  switch (kind) {
    case 'command': return 'Command';
    case 'watch': return 'Watch';
    case 'workflow': return 'Workflow';
    default: return 'Task';
  }
}

/** Format milliseconds as a human-readable duration string. */
function formatDuration(ms: number): string {
  const totalSecs = Math.floor(ms / 1000);
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  return `${totalSecs > 0 ? `${totalSecs}s` : ''}`;
}

/** True for statuses that mean the task has finished (success or failure). */
function isTerminal(status: BackgroundItem['status']): boolean {
  return status === 'completed' || status === 'failed' || status === 'killed' || status === 'stopped';
}

/** Map a background task's status to our StatusIcon status prop. */
function taskStatusGlyph(status: BackgroundItem['status']): 'working' | 'idle' | 'error' | 'done' {
  switch (status) {
    case 'paused': return 'idle';
    case 'failed': case 'killed': return 'error';
    case 'completed': case 'stopped': return 'done';
    default: return 'working';
  }
}

/** One-line detail for a non-agent background item row. */
function itemDetail(item: BackgroundItem): string {
  const k = kindLabel(item.kind);
  const { status, detail, duration_ms } = item;
  if (detail && !isTerminal(status)) return detail; // summary replaces kind label while running
  if (status === 'failed' || status === 'killed') return `${k} · failed${detail ? `: ${detail}` : ''}`;
  if (status === 'completed') return `${k} · done`;
  if (status === 'stopped') return `${k} · stopped`;
  if (status === 'paused') return `${k} · paused`;
  if (duration_ms != null && duration_ms > 0) return `${k} · running ${formatDuration(duration_ms)}`;
  return k;
}

/** Heading that counts background work by kind, e.g. "Waiting on 2 sub-agents and 1 background command". */
export function backgroundWorkHeading(agents: number, commands: number, watches: number, otherTasks: number): string {
  const parts: string[] = [];
  if (agents > 0) parts.push(`${agents} ${agents === 1 ? 'sub-agent' : 'sub-agents'}`);
  if (commands > 0) parts.push(`${commands} background ${commands === 1 ? 'command' : 'commands'}`);
  if (watches > 0) parts.push(`${watches} ${watches === 1 ? 'watch' : 'watches'}`);
  if (otherTasks > 0) parts.push(`${otherTasks} other ${otherTasks === 1 ? 'task' : 'tasks'}`);
  if (parts.length === 0) return '';
  const list =
    parts.length === 1
      ? parts[0]
      : parts.length === 2
        ? `${parts[0]} and ${parts[1]}`
        : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `Waiting on ${list}`;
}

/**
 * The chat's sub-agents that are working now, each with what it is doing,
 * repainted as their runs move.
 */
export function useWorkingSubagents(children: readonly SessionSummary[]): WorkingSubagent[] {
  useLiveRunsVersion();
  return children
    .filter((child) => !!getLiveRun(child.id))
    .map((child) => ({ id: child.id, title: child.title || 'Sub-agent', detail: childActivity(child, true).detail }));
}

/**
 * Under a finished turn while work it started goes on: each working sub-agent
 * (open it to watch) and each background command or watch, all as one list
 * with the same layout.
 */
export function BackgroundWork({
  tasks,
  agents,
  items = [],
  live = false,
}: {
  tasks: number;
  agents: readonly WorkingSubagent[];
  items?: readonly BackgroundItem[];
  names?: readonly string[]; // kept for callers that have not updated yet
  live?: boolean;
}) {
  const nonAgentItems = items.filter((i) => i.kind !== 'agent');
  // The heading counts what is still being waited on; a finished row only lingers.
  const waiting = nonAgentItems.filter((i) => !isTerminal(i.status));
  const commands = waiting.filter((i) => i.kind === 'command').length;
  const watches = waiting.filter((i) => i.kind === 'watch').length;
  const otherTasks = waiting.filter((i) => i.kind !== 'command' && i.kind !== 'watch').length;
  const hasItems = nonAgentItems.length > 0 || agents.length > 0;

  // During a turn: show only when we have named items or agents; the status line carries the count.
  if (live && !hasItems) return null;
  // After a turn: show while tasks run, or while we have agents/items.
  if (!live && tasks <= 0 && !hasItems) return null;

  const noAgents = agents.length === 0;
  let heading: string;
  if (live) {
    heading = 'Running in the background';
  } else if (hasItems) {
    const h = backgroundWorkHeading(agents.length, commands, watches, otherTasks);
    // Only finished rows left, lingering before they drop off.
    heading = !h ? 'Finished in the background' : noAgents && waiting.length > 0 ? `${h}. It continues here when one finishes.` : h;
  } else {
    // Fallback: structured items not yet received but tasks > 0.
    heading = `${claudeBackgroundLabel(tasks)}. It continues here when one finishes.`;
  }

  return (
    <div data-claude-background role="status" className="text-xs">
      <p className="flex items-center gap-2 px-3 font-medium text-ink-soft">
        {/* Only the count-only fallback has no rows to carry a glyph, so only it shows one here. */}
        {!hasItems && <StatusIcon status="working" />}
        <span>{heading}</span>
      </p>
      {hasItems && (
        <ul className="mt-1" data-background-names={nonAgentItems.length > 0 ? '' : undefined}>
          {agents.map((agent) => (
            <li key={agent.id}>
              <button
                type="button"
                className="quiet-row"
                data-background-agent={agent.id}
                title={`Open ${agent.title}`}
                onClick={() => useStore.getState().openChatPane(agent.id)}
              >
                <StatusIcon status="working" />
                <span className="shrink-0 font-medium text-ink">{agent.title}</span>
                <span className="min-w-0 truncate text-ink-faint">{agent.detail}</span>
              </button>
            </li>
          ))}
          {nonAgentItems.map((item) => (
            <li
              key={item.id}
              // The same box as a sub-agent's quiet-row, without its hover: nothing to open.
              className="flex w-full min-w-0 items-center gap-[var(--q-inline)] rounded-lg px-3 py-2"
              data-background-item={item.id}
              data-status={item.status ?? 'running'}
              title={`${item.name}: ${itemDetail(item)}`}
            >
              <StatusIcon status={taskStatusGlyph(item.status)} />
              <span className="shrink-0 font-medium text-ink">{item.name}</span>
              <span className="min-w-0 truncate text-ink-faint">{itemDetail(item)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The line under a finished turn while Claude Code still works in the background. */
export function ClaudeBackgroundTasks({ tasks }: { tasks: number }) {
  return <BackgroundWork tasks={tasks} agents={[]} />;
}

/** {@link BackgroundWork} for a chat, with its working sub-agents and background items read live. */
export function ChatBackgroundWork({
  tasks,
  subAgents,
  sessionId,
  live,
}: {
  tasks: number;
  subAgents: readonly SessionSummary[];
  sessionId: string;
  live?: boolean;
}) {
  return (
    <BackgroundWork
      tasks={tasks}
      agents={useWorkingSubagents(subAgents)}
      items={useClaudeBackgroundItems(sessionId)}
      live={live}
    />
  );
}
