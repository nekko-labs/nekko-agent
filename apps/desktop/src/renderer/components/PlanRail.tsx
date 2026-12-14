import { SubagentRoute } from './SubagentRoute.js';
import { chatArtifacts } from '../chatArtifacts.js';
import { MonitorArtifacts } from './MonitorArtifacts.js';
import { MonitorProject } from './MonitorProject.js';
import { SimulatorSection } from './Simulators.js';
import React, { useEffect, useMemo, useRef } from 'react';
import type { QueuedPrompt, Session, SessionSummary } from '@nekko-agent/shared';
import { agentMonitorRelevant, chatStrategy, queueItemPayload, skillNamesOf } from '@nekko-agent/shared';
import { useLiveRunsVersion, getLiveRun, runningSessionIds } from '../liveRuns.js';
import { childActivity, activitySentence } from '../subagentActivity.js';
import { useStore } from '../store.js';
import { stableSelector } from '../selectStable.js';
import { useShown } from '../simpleMode.js';
import { ChatIcon, ControlPanelIcon, MinimizeIcon, RobotIcon } from '../icons.js';

/** Artifacts, project, active delegates and queued follow-ups. The plan itself rides the composer (PlanSheet). */
function queueLabel(item: QueuedPrompt): string {
  const payload = queueItemPayload(item);
  const bits = [payload.text || '(no text)'];
  const skills = skillNamesOf(payload.skill);
  if (skills.length) bits.push(skills.map((n) => `/${n}`).join(' '));
  if (payload.images?.length) bits.push(`${payload.images.length} image${payload.images.length === 1 ? '' : 's'}`);
  return bits.join(' · ');
}


/**
 * Opens the Agent Monitor. It sits in the chat's header, never over the
 * transcript. In Simple it shows only while agents work in the background.
 */
export function AgentMonitorButton({ sessionId, subAgents, backgroundTasks, planSteps }: {
  sessionId: string;
  subAgents: readonly { id: string }[];
  backgroundTasks: number;
  planSteps: { done: number; total: number };
}) {
  useLiveRunsVersion();
  const runningSubAgents = subAgents.filter((c) => !!getLiveRun(c.id)).length;
  if (!useShown('agent-monitor', { agents: agentMonitorRelevant({ runningSubAgents, backgroundTasks }) })) return null;
  return (
    <button
      type="button"
      className="plan-rail-toggle"
      data-plan-toggle
      onClick={() => useStore.getState().setPlanRail(sessionId, true)}
      title="Show Agent Monitor: plan, sub-agents and queue"
      aria-label="Show Agent Monitor"
    >
      <ControlPanelIcon className="h-4 w-4" /><span>Agent Monitor</span>
      {planSteps.total > 0 && <span className="plan-rail-toggle-count tabular-nums">{planSteps.done}/{planSteps.total}</span>}
    </button>
  );
}

const childrenOf = stableSelector((s: { sessions: SessionSummary[] }, id) => s.sessions.filter((c) => c.parentSessionId === id));

export function PlanRail({ sessionId, session, onMinimize }: {
  sessionId: string;
  session: Session | null;
  /** Closes the panel; the header's Agent Monitor button then reopens it. */
  onMinimize?: () => void;
}) {
  // Only this chat's children: the list keeps each unchanged summary's identity, so an unrelated chat finishing does not re-render the rail.
  const children = useStore((s) => childrenOf(s, sessionId));
  const openChatPane = useStore((s) => s.openChatPane);
  const orchestration = useStore((s) => s.settings?.orchestration);
  const spawnAllowed = chatStrategy(session?.orchestrationMode, orchestration?.strategy).allowsSpawn;
  const activityVersion = useLiveRunsVersion();
  const discovered = useRef(new Set<string>());
  useEffect(() => {
    const unknown = runningSessionIds().filter(id => id !== sessionId && !useStore.getState().sessions.some(s => s.id === id) && !discovered.current.has(id));
    if (!unknown.length) return;
    unknown.forEach(id => discovered.current.add(id));
    void useStore.getState().refreshSessions();
  }, [activityVersion, children, sessionId]);
  // Keep completed delegates available here until the user chooses to open
  // them; spawning alone never opens another window.
  const activeChildren = children;
  const queued = session?.queue ?? [];
  const settings = useStore(s => s.settings);
  const basePath = session?.workspaceId ? session.gitWorktrees?.[session.workspaceId]?.path ?? settings?.workspaces.find(w => w.id === session.workspaceId)?.path : undefined;
  const artifacts = useMemo(() => {
    const unique = new Map();
    for (const message of session?.messages ?? []) if (message.role === 'assistant') for (const artifact of chatArtifacts(message.content, basePath)) unique.set(artifact.path.toLowerCase(), artifact);
    return [...unique.values()];
  }, [session?.messages, basePath]);

  return (
    <aside className="flex h-full w-full flex-col overflow-hidden border-l border-line" style={{ background: 'transparent' }} aria-label="Plan and sub-agents">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <ControlPanelIcon className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink-soft">Agent Monitor</span>
        {/* Minimizing hides the panel and brings back the header's Agent
            Monitor button, which reopens it (shown while agents work). */}
        {onMinimize && <button type="button" className="-mr-1 grid h-5 w-5 shrink-0 place-items-center rounded-md text-ink-faint hover:bg-surface-2 hover:text-ink" data-plan-minimize onClick={onMinimize} title="Minimize Agent Monitor" aria-label="Minimize Agent Monitor"><MinimizeIcon className="h-3.5 w-3.5" /></button>}
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3">
        <SimulatorSection sessionId={sessionId} />
        <MonitorArtifacts key={sessionId} sessionId={sessionId} artifacts={artifacts} hydrated={!!session && session.id === sessionId && Array.isArray(session.messages)} />
        <MonitorProject sessionId={sessionId} projectPath={basePath} />
        <section>
          <div className="mb-1 flex items-center gap-2">
            <span className="text-xs font-medium text-ink-soft">Sub-agents</span>
            {activeChildren.length > 0 && <span className="text-2xs tabular-nums text-ink-faint">{activeChildren.length}</span>}
          </div>
          {activeChildren.length === 0 ? <p className="px-0.5 text-2xs leading-snug text-ink-faint">{spawnAllowed ? 'No sub-agents working right now.' : 'Delegation is off. Check Orchestration mode in Approach and Settings → Agents.'}</p> : (
            <div className="space-y-0.5">{activeChildren.map((c) => {
              const a = childActivity(c, !!getLiveRun(c.id));
              return <button key={c.id} className="flex w-full items-start gap-2 rounded-lg px-1 py-1 text-left hover:bg-surface-2" onClick={() => openChatPane(c.id)} title={`Open ${c.title}`}>
                <RobotIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-faint" />
                <span className="min-w-0 flex-1"><span className="block truncate text-xs text-ink-soft">{c.title}</span>
                  <SubagentRoute child={c} />
                  <span className="block truncate text-2xs text-ink-faint">{activitySentence(a)}</span>
                </span>
              </button>;
            })}</div>
          )}
        </section>
        {queued.length > 0 && <section>
          <div className="mb-1 text-xs font-medium text-ink-soft">After this · {queued.length}</div>
          {queued.map((q, i) => {
            const payload = queueItemPayload(q);
            const label = queueLabel(q);
            return <div key={i} className="flex items-start gap-2 px-1 py-0.5"><ChatIcon className="mt-0.5 h-3 w-3 shrink-0 text-ink-faint" /><span className="min-w-0 flex-1 truncate text-2xs text-ink-faint" title={label}>{label}</span>{!!skillNamesOf(payload.skill).length && <span className="text-2xs text-ink-faint">{skillNamesOf(payload.skill).map((n) => `/${n}`).join(' ')}</span>}{!!payload.images?.length && <span className="text-2xs text-ink-faint">{payload.images.length} img</span>}</div>;
          })}
        </section>}
      </div>
    </aside>
  );
}
