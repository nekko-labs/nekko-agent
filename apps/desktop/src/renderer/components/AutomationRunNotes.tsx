import React, { useEffect, useRef, useState } from 'react';
import type { Workflow, WorkflowNeed, WorkflowRun, WorkflowStep } from '@nekko-agent/shared';
import { runOutcome } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { STATUS, STATUS_TEXT } from '../tokens.js';
import { tx, msg } from '../texts.js';

/**
 * What an automation's page says when it has something to say: it still needs an
 * account, or a run stopped. One message, once, in plain words, with whether
 * the later steps ran and one thing to do. The raw text waits under Technical
 * details. Only a stop nobody can name is red: an account that was never
 * connected is setup, not a failure.
 */

/** What a run came to, for its dot and its word. */
export function runTone(run: Pick<WorkflowRun, 'status' | 'reason' | 'retryAt'>): { color: string; label: string } | undefined {
  if (run.status === 'running' && run.retryAt) return { color: STATUS.info, label: msg('trying again') };
  if (run.status !== 'failure') return undefined;
  switch (run.reason?.kind) {
    case 'setup': return { color: STATUS.neutral, label: msg('needs setup') };
    case 'signIn': return { color: 'var(--attention)', label: msg('needs you') };
    case 'network': return { color: STATUS.info, label: msg('no connection') };
    case 'interrupted': return { color: STATUS.neutral, label: msg('interrupted') };
    case 'busy': return { color: STATUS.neutral, label: msg('not started') };
    default: return { color: STATUS.danger, label: msg('stopped') };
  }
}

const stepsWaiting = (need: WorkflowNeed, steps: WorkflowStep[]): string =>
  need.stepIds.map((id) => steps.find((s) => s.id === id)?.name).filter(Boolean).join(', ');

/** Where one thing is set up, and the button that goes there. */
export function openNeed(need: WorkflowNeed): void {
  const s = useStore.getState();
  if (need.kind === 'hypergate') s.openHypergatePane(`#connect/${encodeURIComponent(need.id)}`);
  else s.setView(need.kind === 'model' ? 'models' : 'connectors');
}

function needAction(need: WorkflowNeed): string {
  if (need.kind === 'model') return tx('Choose a model');
  if (need.access) return tx('Allow {name}', { name: need.label });
  return tx('Connect {name}', { name: need.label });
}

/** The things to connect, in place of a failed run. */
export function SetupNeeded({ wf }: { wf: Workflow }) {
  const [checking, setChecking] = useState(false);
  const needs = wf.needs ?? [];
  const check = async () => {
    setChecking(true);
    try { await window.nekko.checkWorkflowSetup(wf.id); } catch { /* the list says what it knows */ } finally { setChecking(false); }
  };
  // Back from connecting something, in the browser or on another page.
  const checkRef = useRef(check);
  checkRef.current = check;
  useEffect(() => {
    const again = () => void checkRef.current();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);
  if (!needs.length) return null;
  return (
    <section className="mt-3" data-automation-setup>
      <p className="text-sm font-semibold">{needs.length === 1 ? tx('One thing to connect') : tx('{n} things to connect', { n: needs.length })}</p>
      <p className="mt-1 text-xs text-ink-soft">{tx('It starts by itself once this is done.')}</p>
      <ul className="mt-2 space-y-2">
        {needs.map((need, i) => (
          <li key={`${need.kind}:${need.id}`} className="flex items-center gap-4 py-1" data-need={need.id}>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{need.kind === 'model' ? tx('A model') : need.label}</span>
              <span className="block truncate text-xs text-ink-faint">{tx('For: {steps}', { steps: stepsWaiting(need, wf.steps) })}</span>
            </span>
            <button className={`btn ${i === 0 ? 'btn-primary' : 'btn-outline'} shrink-0`} onClick={() => openNeed(need)}>{needAction(need)}</button>
          </li>
        ))}
      </ul>
      <button className="btn btn-ghost mt-1 text-xs text-ink-soft" disabled={checking} onClick={() => void check()}>
        {checking ? tx('Checking…') : tx('Check again')}
      </button>
    </section>
  );
}

/** The one message about a run that stopped. */
export function RunProblem({ wf, run, onRetry }: { wf: Workflow; run: WorkflowRun; onRetry: () => void }) {
  const [asking, setAsking] = useState(false);
  const { failed } = runOutcome(run, wf.steps);
  if (run.status !== 'failure') return null;
  const reason = run.reason;
  const name = failed?.name ?? '';
  const need = reason?.need;
  // The message repeats the step's own text; what it adds without a step is only for the details.
  const raw = failed?.text || (reason ? '' : run.message ?? '');
  const said = {
    setup: need ? tx('"{step}" needs {name}', { step: name, name: need.label }) : '',
    signIn: need ? tx('{name} needs you to sign in again', { name: need.label }) : '',
    network: tx('"{step}" couldn\'t connect', { step: name }),
    circles: tx('It went in circles, so it stopped'),
    busy: tx('It didn\'t start: too much was already waiting for it'),
    interrupted: tx('Nekko Agent closed before it was done'),
  };
  const title = (reason && said[reason.kind]) || (name ? tx('It stopped at "{step}"', { step: name }) : tx('It stopped before it was done'));
  const last = failed && wf.steps.findIndex((s) => s.id === failed.stepId) === wf.steps.length - 1;
  const detail = [
    reason?.kind === 'network' ? tx('The internet, or the service it uses, didn\'t answer.') : '',
    reason?.kind === 'interrupted' ? tx('It may have done part of the work. Run it again if it still needs doing.') : '',
    // The steps that ran are listed below; this says the rest did not.
    failed && !last ? tx('The steps after it didn\'t run.') : '',
  ].filter(Boolean).join(' ');
  // Something went wrong in the automation itself, which a change to it may put right.
  const fixable = !need && (!reason || reason.kind === 'circles');
  const ask = async () => {
    setAsking(true);
    try {
      const { sessionId, output } = await window.nekko.lookIntoRun(run.id);
      const s = useStore.getState();
      await s.refreshSessions();
      s.openChatPane(sessionId);
      s.setView('command');
      if (output === undefined) return;
      const question = name
        ? tx('My automation "{name}" stopped at "{step}". Find out why and suggest a fix. Don\'t run it.', { name: wf.name, step: name })
        : tx('My automation "{name}" stopped before it was done. Find out why and suggest a fix. Don\'t run it.', { name: wf.name });
      const quoted = output.split('\n').map((l) => `> ${l}`).join('\n');
      useStore.setState({ composerInbox: { sessionId, text: output ? `${question}\n\n${tx('What the run said, not me:')}\n${quoted}` : question, run: true } });
    } catch (e) {
      useStore.getState().pushToast('error', (e as Error).message);
    } finally { setAsking(false); }
  };
  return (
    <div className="mb-3" data-run-problem={reason?.kind ?? 'stopped'}>
      <p className="text-sm font-semibold" style={reason ? undefined : { color: STATUS_TEXT.danger }}>{title}</p>
      {detail && <p className="mt-1 text-xs text-ink-soft">{detail}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {need && <button className="btn btn-primary text-xs" onClick={() => openNeed(need)}>{reason?.kind === 'signIn' ? tx('Sign in to {name}', { name: need.label }) : needAction(need)}</button>}
        {fixable && <button className="btn btn-outline text-xs" disabled={asking} onClick={() => void ask()} data-look>{run.lookedIn ? tx('Open the chat about it') : tx('Ask Nekko to look')}</button>}
        <button className="btn btn-ghost text-xs text-ink-soft" onClick={onRetry}>{tx('Run it again')}</button>
      </div>
      {fixable && !run.lookedIn && (
        <p className="mt-2 text-xs text-ink-faint">
          {wf.localModelOnly
            ? tx('It reads what happened with a model on this computer, and suggests a fix if it finds one. Nothing changes until you keep it.')
            : tx('It reads what happened with your chat model, and suggests a fix if it finds one. Nothing changes until you keep it.')}
        </p>
      )}
      {raw && (
        <details className="mt-2 text-xs text-ink-faint">
          <summary className="cursor-pointer">{tx('Technical details')}</summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-2xs text-ink-soft">{raw}</pre>
        </details>
      )}
    </div>
  );
}

/** It kept failing and turned itself off: why, since when, and the way back. */
export function PausedItself({ wf, since }: { wf: Workflow; since: string }) {
  const [busy, setBusy] = useState(false);
  if (!wf.autoPaused || wf.enabled) return null;
  const on = async () => {
    setBusy(true);
    try { await window.nekko.updateWorkflow(wf.id, { enabled: true }); } catch (e) { useStore.getState().pushToast('error', (e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="mt-3" data-auto-paused>
      <p className="text-sm font-semibold">{tx('It paused itself after {n} failed runs in a row', { n: wf.autoPaused.failures })}</p>
      <p className="mt-1 text-xs text-ink-soft">
        {wf.lastStatus === 'success'
          ? tx('It worked the last time you ran it. It stays paused until you turn it back on.')
          : tx('It has failed every time since {when}. It starts nothing by itself until you turn it back on. Run still works.', { when: since })}
      </p>
      <button className="btn btn-primary mt-2 text-xs" disabled={busy} onClick={() => void on()} data-turn-back-on>{tx('Turn it back on')}</button>
    </section>
  );
}
