import React from 'react';
import { ORCHESTRATION_CHOICES, type OrchestrationStrategy } from '@nekko-agent/shared';
import { tx, useTexts } from '../texts.js';

export const orchestrationSummary = () => ORCHESTRATION_CHOICES.map(({ label, description }) =>
  tx(label) + ': ' + tx(description)).join(' ');

function Branch({ merge = false }: { merge?: boolean }) {
  return (
    <svg width="28" height="32" viewBox="0 0 28 32" fill="none" stroke="currentColor" strokeLinecap="round">
      <path transform={merge ? 'translate(28 0) scale(-1 1)' : undefined} d="M1 16h6c8 0 6-9 14-9h6M7 16c8 0 6 9 14 9h6" />
    </svg>
  );
}

/** Each description also stands alone for screen readers. */
function Route({ mode }: { mode: OrchestrationStrategy }) {
  return (
    <div aria-hidden="true" data-flow={mode} className="flex items-center gap-2 text-xs text-accent">
      <span>{tx('Lead')}</span>
      {mode === 'swarm' && <><span>→</span><span>{tx('Subagents')}</span></>}
      {mode === 'balanced' && <>
        <Branch />
        <span className="text-center leading-[18px]">{tx('Direct')}<br />{tx('Subagents')}</span>
        <Branch merge />
      </>}
      <span>→</span><span>{tx('Answer')}</span>
    </div>
  );
}

export function OrchestrationGuide() {
  useTexts();
  return (
    <div className="grid gap-4 py-1">
      {ORCHESTRATION_CHOICES.map(({ id, label, description }) => (
        <div key={id} className="grid gap-1">
          <strong className="font-semibold">{tx(label)}</strong>
          <Route mode={id} />
          <span className="font-normal text-ink-soft">{tx(description)}</span>
        </div>
      ))}
    </div>
  );
}
