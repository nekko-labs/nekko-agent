import type { AppSettings } from '@nekko-agent/shared';
import type { DevState } from '../../store.js';
import { EXPERIMENTAL_FLAGS } from '../../settingsIndex.js';
import { ONBOARDING_STEPS } from '../onboarding/onboardingMachine.js';

export type FlagKey = (typeof EXPERIMENTAL_FLAGS)[number]['key'];

/** Every flag defaults to off, so a flag that is on differs from its default. */
export function flagChanged(settings: AppSettings | null | undefined, key: FlagKey): boolean {
  return settings?.experimental?.[key] === true;
}

export function changedFlagCount(settings: AppSettings | null | undefined): number {
  return EXPERIMENTAL_FLAGS.filter((f) => flagChanged(settings, f.key)).length;
}

/** Every registry flag back to off; keys outside the registry stay as they are. */
export function flagsResetPatch(settings: AppSettings | null | undefined): Pick<AppSettings, 'experimental'> {
  const experimental = { ...settings?.experimental };
  for (const f of EXPERIMENTAL_FLAGS) experimental[f.key] = false;
  return { experimental };
}

/** The pages Replay can start at: every setup page. */
export const REPLAY_STEPS = ONBOARDING_STEPS;

/** The screens Open a state can show. */
export const DEV_STATES: { id: DevState; label: string }[] = [
  { id: 'firstChat', label: 'First chat' },
  { id: 'firstLocalModel', label: 'First local model' },
  { id: 'billingFree', label: 'Billing: no plan' },
  { id: 'billingTrial', label: 'Billing: trial' },
  { id: 'billingActive', label: 'Billing: active' },
  { id: 'billingFailed', label: 'Billing: payment failed' },
  { id: 'billingEnding', label: 'Billing: canceled' },
  { id: 'billingEnded', label: 'Billing: ended' },
];

export const devStateLabel = (state: DevState) => DEV_STATES.find((s) => s.id === state)?.label ?? state;
