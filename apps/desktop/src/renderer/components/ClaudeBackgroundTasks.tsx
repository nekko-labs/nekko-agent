import { useEffect, useState } from 'react';
import type { BackgroundItem, SessionSummary } from '@nekko-agent/shared';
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
    window.nekko.claudeBackgroundTasks?.()
      .then((all) => { if (live) setTasks(all?.[sessionId] ?? 0); })
      .catch(() => {});
    const off = window.nekko.onAgentEvent((e) => {
      if (e.type === 'claude_code_background' && e.sessionId === sessionId) setTasks(e.tasks);
    });
    return () => { live = false; off(); };
  }, [sessionId]);
  return tasks;
}

/** Structured background work items from the latest `claude_code_background` event. */
export function useClaudeBackgroundItems(sessionId: string): BackgroundItem[] {
  const [items, setItems] = useState<BackgroundItem[]>([]);
  useEffect(() => {
    setItems([]);
    return window.nekko.onAgentEvent((e) => {
      if (e.type === 'claude_code_background' && e.sessionId === sessionId) {
        setItems(e.items ?? []);
      }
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
  const commands = nonAgentItems.filter((i) => i.kind === 'command').length;
  const watches = nonAgentItems.filter((i) => i.kind === 'watch').length;
  const otherTasks = nonAgentItems.filter((i) => i.kind !== 'command' && i.kind !== 'watch').length;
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
    heading = noAgents && nonAgentItems.length > 0 ? `${h}. It continues here when one finishes.` : h;
  } else {
    // Fallback: structured items not yet received but tasks > 0.
    heading = `${claudeBackgroundLabel(tasks)}. It continues here when one finishes.`;
  }

  return (
    <div data-claude-background role="status" className="text-xs">
      <p className="flex items-center gap-2 px-3 font-medium text-ink-soft">
        {noAgents && nonAgentItems.length > 0 && <StatusIcon status="working" />}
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
              className="flex w-full min-w-0 items-center gap-2 px-3 py-2"
              data-background-item={item.id}
            >
              <StatusIcon status="working" />
              <span className="shrink-0 font-medium text-ink">{item.name}</span>
              <span className="min-w-0 truncate text-ink-faint">{kindLabel(item.kind)}</span>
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
