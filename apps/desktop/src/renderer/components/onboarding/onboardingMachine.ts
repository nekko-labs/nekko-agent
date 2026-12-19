import type { WizardStepDef } from './WizardShell.js';

export type StepOutcome = 'done' | 'skipped';

/**
 * Setup's pages, in order (onboarding v8, Option A): Hello, Updates, You,
 * Models (on this computer), Cloud models, Setting up (then Ready), Your old
 * chats (only when an export is found), Make it yours. The
 * last page finishes setup and opens the first chat.
 */
export const ONBOARDING_STEPS = [
  { id: 'welcome', title: 'Hello' },
  { id: 'updates', title: 'Updates' },
  { id: 'you', title: 'You' },
  { id: 'models', title: 'Models' },
  { id: 'cloud', title: 'Cloud models' },
  { id: 'setup', title: 'Setting up' },
  { id: 'import', title: 'Your old chats' },
  { id: 'look', title: 'Make it yours' },
] as const satisfies readonly WizardStepDef[];

export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number]['id'];

/**
 * The pages to walk through: Your old chats only when an export was found, and
 * no Make it yours when signing in brought the answers back (You then says
 * welcome back instead of asking).
 */
export function onboardingSteps(exportFound: boolean, restored = false): readonly WizardStepDef[] {
  return ONBOARDING_STEPS.filter((s) => (s.id !== 'import' || exportFound) && (s.id !== 'look' || !restored));
}

/** Pages laid out wider than the centred column. None today; kept for a page that needs a grid. */
export const WIDE_STEP_IDS = new Set<string>();

/**
 * Pages with their own "Not now" or "Skip". Hello (the Terms) is required.
 * Cloud models asks for at least one model across Models and Cloud models,
 * and keeps a Skip so nobody is stuck in setup without one (Models on the
 * main screen adds one later). Updates and You carry their own buttons.
 */
export const SKIPPABLE_STEP_IDS = new Set<string>(['cloud', 'import']);

/** A page id saved by an older setup, read as the page that replaced it. */
export function currentStepId(saved: string): string {
  return saved === 'providers' ? 'models' : saved;
}

/** Pages whose primary action is inside the page (Updates: Keep me posted and Not now). */
export const OWN_BUTTONS_STEP_IDS = new Set<string>(['updates']);

export interface WizardState {
  index: number;
  steps: Record<string, StepOutcome>;
}

export type WizardAction =
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'skipStep' };

interface WizardResult {
  state: WizardState;
  complete: boolean;
}

/**
 * Pure step transition logic for the first-run wizard. The caller owns the
 * current `index` and the `steps` outcome map; this returns the next state and
 * whether the wizard should write `completedAt` and close. There is no
 * skip-everything action: every page is passed through, and the optional ones
 * are skipped one at a time.
 */
export function wizardTransition(
  state: WizardState,
  action: WizardAction,
  pages: readonly WizardStepDef[] = ONBOARDING_STEPS,
): WizardResult {
  const lastIndex = pages.length - 1;
  const outcome = (to: StepOutcome): WizardResult => {
    const steps: Record<string, StepOutcome> = { ...state.steps, [pages[state.index].id]: to };
    return state.index >= lastIndex
      ? { state: { ...state, steps }, complete: true }
      : { state: { ...state, index: state.index + 1, steps }, complete: false };
  };

  switch (action.type) {
    case 'back':
      return { state: { ...state, index: Math.max(0, state.index - 1) }, complete: false };
    case 'next':
      return outcome('done');
    case 'skipStep':
      return outcome('skipped');
  }
}
