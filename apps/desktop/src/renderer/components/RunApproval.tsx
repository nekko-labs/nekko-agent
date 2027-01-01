import React, { useEffect, useState } from 'react';
import type { WorkflowRun, WorkflowStep } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { tx } from '../texts.js';
import { formatBytes } from './storageFormat.js';

/**
 * What a run asks before it goes on (#5806): all of it, then yes or not now.
 * The answer names the exact question it was given to (`hash`), so a yes never
 * covers something that was not on screen.
 */
export function RunApproval({ run, steps }: { run: WorkflowRun; steps: WorkflowStep[] }) {
  const ask = run.approval;
  const pushToast = useStore((s) => s.pushToast);
  const [text, setText] = useState(ask?.text ?? '');
  const [busy, setBusy] = useState(false);
  // It asks about something else now: show that, not what was typed for the last one.
  useEffect(() => { setText(ask?.text ?? ''); }, [ask?.hash]);
  if (run.status !== 'waiting' || !ask) return null;

  const answer = async (yes: boolean) => {
    setBusy(true);
    try {
      const said = await window.nekko.answerWorkflowRun({ runId: run.id, hash: ask.hash, yes, ...(yes && ask.editable && text.trim() !== ask.text ? { text } : {}) });
      if (said.ok) return;
      if (said.why === 'changed') pushToast('info', tx('What it asks about has changed. Look again before you answer.'));
      else if (said.why === 'expired') pushToast('info', tx('Its time to answer has passed, so it did not go on.'));
      else pushToast('info', tx('It was already answered.'));
    } catch (e) {
      pushToast('error', (e as Error).message);
    } finally { setBusy(false); }
  };

  return (
    <section className="mt-3" data-run-approval={run.id}>
      <p className="text-sm font-semibold">{steps.find((s) => s.id === ask.stepId)?.name || tx('It needs your yes')}</p>
      <p className="mt-1 text-xs text-ink-soft">
        {ask.changed ? `${tx('A file changed after it asked, so it asks again.')} ` : ''}
        {tx('Nothing more happens until you answer. Without an answer it stops on {when}.', { when: new Date(ask.expiresAt).toLocaleString([], { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) })}
      </p>
      {ask.editable ? (
        <textarea className="input mt-2 min-h-[260px] w-full resize-y text-sm" aria-label={tx('What it will use')} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      ) : ask.text ? (
        <div className="mt-2 max-h-96 overflow-y-auto whitespace-pre-wrap rounded-lg bg-(--surface) px-3 py-2 text-sm">{ask.text}</div>
      ) : null}
      {ask.files.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-2">
          {ask.files.map((f) => (
            <li key={f.path}>
              <button className="btn btn-outline text-xs" title={f.path} onClick={() => void window.nekko.openPath(f.path)}>
                {tx('Open {name}', { name: f.name })} <span className="text-ink-faint">{formatBytes(f.size)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex items-center gap-2">
        <button className="btn btn-primary" disabled={busy || (!!ask.editable && !text.trim())} onClick={() => void answer(true)}>{tx('Yes, go on')}</button>
        <button className="btn btn-ghost text-ink-soft" disabled={busy} onClick={() => void answer(false)}>{tx('Not now')}</button>
      </div>
    </section>
  );
}
