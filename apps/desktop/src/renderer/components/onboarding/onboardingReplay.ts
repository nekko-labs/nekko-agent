import { ONBOARDING_VERSION, type AppSettings, type OnboardingState } from '@nekko-agent/shared';

/**
 * Open setup again at `step`. Keeps the page outcomes and the accepted Terms:
 * without `steps`, setup's mount treats it as a fresh install and switches a
 * `system` theme to Dark, and without `terms` it asks for them again.
 */
export function replayPatch(prev: OnboardingState | undefined, step = 'welcome'): Pick<AppSettings, 'onboarding'> {
  const onboarding: OnboardingState = { version: ONBOARDING_VERSION, step, steps: prev?.steps ?? {} };
  if (prev?.terms) onboarding.terms = prev.terms;
  return { onboarding };
}

/** Forget setup's progress and Terms; the saved step makes the next launch open it from the start. Answers and models stay. */
export function resetPatch(): Pick<AppSettings, 'onboarding'> {
  return { onboarding: { version: ONBOARDING_VERSION, step: 'welcome' } };
}
