import React from 'react';
import { formatDuration, runDurationMs, runOutcome, runPolicyNote, type Workflow, type WorkflowRun, type WorkflowRunStatus } from '@nekko-agent/shared';
import { msg, tx } from '../../texts.js';
import { STATUS } from '../../tokens.js';
import { RunProblem, runTone } from '../AutomationRunNotes.js';
import { RunApproval } from '../RunApproval.js';
import { StatusDot } from '../primitives/index.js';
import { runWorkflowNow } from './flowActions.js';
import { ago } from './flowModel.js';
import { useFlowScope } from './flowScope.js';

const TONE: Record<WorkflowRunStatus, { color: string; label: string }> = {
  queued: { color: STATUS.neutral, label: msg('queued') },
  running: { color: STATUS.running, label: msg('running') },
  waiting: { color: 'var(--attention)', label: msg('waiting for your yes') },
  success: { color: STATUS.success, label: msg('passed') },
  failure: { color: STATUS.danger, label: msg('stopped') },
  cancelled: { color: STATUS.neutral, label: msg('cancelled') },
};
/** A run's dot and word: a stop with a known reason is not said in red. */
const toneOf = (run: WorkflowRun) => runTone(run) ?? TONE[run.status];
/** What started a run. A schedule's own label is its cron, which few people read. */
const startedBy = (r: WorkflowRun) => (r.triggerKind === 'schedule' ? tx('On a schedule') : r.triggerLabel || r.triggerKind);
const words = (r: WorkflowRun) => [tx(toneOf(r).label), r.endedAt ? formatDuration(runDurationMs(r)) : '', runPolicyNote(r.lowPriority, r.waitedMs)].filter(Boolean).join(' · ');

/** An earlier run that was picked, above its steps: what it came to, and what it needs. */
export function PickedRun({ wf, run }: { wf: Workflow; run: WorkflowRun }) {
  return <div className="flow-problem" data-flow-run={run.id}>
    <p className="flow-ran">{[startedBy(run), ago(run.startedAt), words(run)].join(' · ')}</p>
    {run.status === 'waiting' ? <RunApproval run={run} steps={wf.steps} />
      : run.status === 'failure' ? <RunProblem wf={wf} run={run} onRetry={() => void runWorkflowNow(wf)} />
        : run.message && <p className="flow-quiet">{run.message}</p>}
    <button type="button" className="btn btn-quiet" onClick={() => useFlowScope.getState().pickRun(null)}>{tx('Show the latest run')}</button>
  </div>;
}

const RECENT = 10;
/** Every run that waits its turn, each with Cancel, then the newest others. Picking one puts it on the line. */
export function Runs({ wf, runs, picked }: { wf: Workflow; runs: readonly WorkflowRun[]; picked?: string }) {
  const pick = useFlowScope((s) => s.pickRun);
  const waiting = runs.filter((r) => r.status === 'queued'), over = runs.filter((r) => r.status !== 'queued');
  const shown = [...waiting, ...over.filter((r, n) => n < RECENT || r.id === picked)];
  return <section className="flow-runs" aria-label={tx('History')}>
    <h4>{tx('History')}</h4>
    {!shown.length && <p className="flow-quiet">{tx('No runs yet.')}</p>}
    <ul>{shown.map((r) => {
      const failed = runOutcome(r, wf.steps).failed?.name;
      return <li key={r.id}>
        <button type="button" className="flow-run" aria-pressed={r.id === picked} data-run-id={r.id} onClick={() => pick(r.id === picked ? null : r.id)}>
          <StatusDot color={toneOf(r).color} pulse={r.status === 'running'} />
          <span dir="auto">{startedBy(r)}</span>
          <small>{[words(r), failed && tx('at {step}', { step: failed }), ago(r.startedAt)].filter(Boolean).join(' · ')}</small>
        </button>
        {r.status === 'queued' && <button type="button" className="btn btn-quiet" data-cancel-waiting={r.id} aria-label={tx('Cancel the waiting run: {name}', { name: r.triggerLabel || r.triggerKind })} onClick={(e) => {
          // This button goes away with the wait; keep the keyboard on the run's row.
          (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
          void window.nekko.cancelWorkflowRun(r.id);
        }}>{tx('Cancel')}</button>}
      </li>;
    })}</ul>
  </section>;
}
