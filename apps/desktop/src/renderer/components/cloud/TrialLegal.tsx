/**
 * Shared trial legal gate: age confirmation (18+), EU/EEA/GB withdrawal waiver,
 * renewal copy and terms links. Used in both the walkthrough (CloudSignIn plan
 * step) and Account > Plan and billing (AccountBilling none state).
 *
 * Decision 10: no real prices. The legal copy uses generic "trial" language;
 * specific trial-length figures live in the private catalog file only.
 */

import React from 'react';

export interface TrialLegalState {
  ageConfirmed: boolean;
  waiverAccepted: boolean;
}

/** Returns true when the state passes the legal gate for the given account. */
export function trialLegalValid(state: TrialLegalState, requiresWaiver: boolean): boolean {
  return state.ageConfirmed && (!requiresWaiver || state.waiverAccepted);
}

/**
 * Legal checkboxes and copy for starting a free trial. Renders the age
 * confirmation, the EU/EEA/GB withdrawal waiver (when required), renewal copy
 * and legal links. The parent controls the state.
 */
export function TrialLegalContent({ requiresWaiver, state, onChange }: {
  requiresWaiver: boolean;
  state: TrialLegalState;
  onChange: (s: TrialLegalState) => void;
}) {
  return (
    <div className="space-y-2">
      <label className="flex items-start gap-2 text-xs" data-testid="trial-age-confirm">
        <input
          type="checkbox"
          className="mt-0.5 shrink-0"
          checked={state.ageConfirmed}
          onChange={(e) => onChange({ ...state, ageConfirmed: e.target.checked })}
        />
        <span>I confirm I am 18 years old or older.</span>
      </label>
      {requiresWaiver && (
        <label className="flex items-start gap-2 text-xs" data-testid="trial-withdrawal-waiver">
          <input
            type="checkbox"
            className="mt-0.5 shrink-0"
            checked={state.waiverAccepted}
            onChange={(e) => onChange({ ...state, waiverAccepted: e.target.checked })}
          />
          <span>
            I understand that my trial begins immediately and I waive my right to withdraw from this purchase
            within the statutory cooling-off period (Consumer Rights Directive 2011/83/EU).
          </span>
        </label>
      )}
      <p className="text-2xs text-ink-faint">
        Your trial starts today. You will be reminded before it ends. To subscribe after the trial, a payment
        method is needed. You can cancel at any time.{' '}
        <button
          type="button"
          className="underline"
          onClick={() => void window.nekko.openPath('https://nekkoagent.com/terms')}
        >
          Terms
        </button>
        {' '}&amp;{' '}
        <button
          type="button"
          className="underline"
          onClick={() => void window.nekko.openPath('https://nekkoagent.com/privacy')}
        >
          Privacy
        </button>
        .
      </p>
    </div>
  );
}
