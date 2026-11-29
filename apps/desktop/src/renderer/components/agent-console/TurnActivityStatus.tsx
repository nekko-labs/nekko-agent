import { useEffect, useState } from 'react';
import { shortLiveStatus } from '@nekko-agent/shared';
import { lastHeardAt, type LiveRun } from '../../liveRuns.js';
import { usePaneVisible } from '../../paneVisibility.js';
import { isRunningTool } from './toolProgress.js';
import { fmtElapsed } from './ActivityGroup.js';
import { NEKKO_WORKER, workingLine, type Worker } from './workingVerbs.js';

/** Report observed state, not a guess that a quiet provider is hung. */
export function turnActivityLabel(run: LiveRun, pendingCallId?: string, backgroundTasks = 0, who: Worker = { worker: NEKKO_WORKER, verb: 'working' }): string {
  if (pendingCallId) return 'Waiting for your approval';
  if (shortLiveStatus(run.activity) === 'Paused') return 'Paused until this computer is free';
  if (run.retrying) return 'Waiting to retry the model';
  const items = run.blocks.flatMap(block => block.kind === 'activity' ? block.items : []);
  const running = items.filter(item => isRunningTool(item));
  if (running.length) return `Running ${running.length} tool${running.length === 1 ? '' : 's'}`;
  if (run.reasoningStartedAt || run.phase === 'thinking') return 'Thinking';
  if (run.generation) return `${who.worker} is responding`;
  // Claude Code holds its turn open, saying nothing, while work it started runs on.
  // After a tool the model still owes an answer, so that wait stays a model wait.
  if (backgroundTasks > 0 && run.blocks[run.blocks.length - 1]?.kind !== 'activity') return `Waiting on ${backgroundTasks} background ${backgroundTasks === 1 ? 'task' : 'tasks'}`;
  if (run.phase === 'launching') return 'Starting Claude Code';
  if (run.phase === 'hooks') return 'Running session hooks';
  // The answer is written; Claude Code reports the turn done a second or more later.
  if (run.phase === 'finishing') return 'Finishing up';
  return run.tools.length ? `Tools finished · ${workingLine(who)}` : workingLine(who);
}

/** "Last activity 4m ago" once a wait has been silent for a minute; a running tool or a thought has its own clock. */
export function quietFor(label: string, heardAt: number | undefined, now: number): string {
  const quiet = now - (heardAt ?? now);
  return quiet < 60_000 || /^(Running \d|Thinking|Paused|Waiting for your)/.test(label) ? '' : `Last activity ${fmtElapsed(quiet)} ago`;
}

/** Outside collapsible steps, and absent once the turn actually finishes. */
export function TurnActivityStatus({ run, pendingCallId, backgroundTasks, who }: { run: LiveRun; pendingCallId?: string; backgroundTasks?: number; who?: Worker }) {
  const visible = usePaneVisible();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible, run.startedAt]);
  const label = turnActivityLabel(run, pendingCallId, backgroundTasks, who);
  const quiet = quietFor(label, lastHeardAt(run.sessionId), now);
  return <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-ink-faint" data-turn-activity>
    <span className="font-medium text-ink-soft">{label}</span>
    <span className="tabular-nums">· Turn elapsed {fmtElapsed(Math.max(0, now - run.startedAt))}</span>
    {quiet && <span className="tabular-nums" data-turn-quiet>· {quiet}</span>}
    <span className="basis-full text-2xs">Tool times measure individual calls, not the whole reply.</span>
  </div>;
}
