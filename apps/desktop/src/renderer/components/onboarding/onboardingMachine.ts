import type { WizardStepDef } from './WizardShell.js';

export type StepOutcome = 'done' | 'skipped';

/**
 * Setup's pages, in order: Hello, You, Models (on this computer), Cloud models,
 * Setting up (then Ready), Make it yours. The last page finishes setup and opens
 * the first chat. The Nekko Cloud updates offer is not a page: it is a pop-up on
 * the main screen after setup (`UpdatesDialog`).
 *
 * There is no "Your old chats" page: it showed only when a chat export sat in
 * Downloads, and looking for one made the OS ask for the Downloads folder in the
 * middle of setup. Importing is in Settings > System > Import chats, where the
 * person picks the file themselves.
 */
export const ONBOARDING_STEPS = [
  { id: 'welcome', title: 'Hello' },
  { id: 'you', title: 'You' },
  { id: 'models', title: 'Models' },
  { id: 'cloud', title: 'Cloud models' },
  { id: 'setup', title: 'Setting up' },
  { id: 'look', title: 'Make it yours' },
] as const satisfies readonly WizardStepDef[];

export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number]['id'];

/**
 * The pages to walk through: no Make it yours when signing in brought the
 * answers back (You then says welcome back instead of asking).
 */
export function onboardingSteps(restored = false): readonly WizardStepDef[] {
  return ONBOARDING_STEPS.filter((s) => s.id !== 'look' || !restored);
}

/** Pages laid out wider than the centred column. None today; kept for a page that needs a grid. */
export const WIDE_STEP_IDS = new Set<string>();

/**
 * Pages with their own "Skip". Hello (the Terms) is required. Cloud models asks
 * for at least one model across Models and Cloud models, and keeps a Skip so
 * nobody is stuck in setup without one (Models on the main screen adds one later).
 */
export const SKIPPABLE_STEP_IDS = new Set<string>(['cloud']);

/**
 * A page id saved by an older setup, read as the page that replaced it: the old
 * Providers page is Models; Updates (after Hello, now a pop-up after setup) is You;
 * Your old chats (before Make it yours, now in Settings) is Make it yours.
 */
export function currentStepId(saved: string): string {
  if (saved === 'providers') return 'models';
  if (saved === 'updates') return 'you';
  if (saved === 'import') return 'look';
  return saved;
}

/**
 * Where page `id` sits in `steps`. A page this person doesn't get (Make it yours
 * after signing in brought the answers back) resumes on the last page before it,
 * never back on Hello; an unknown id starts at Hello.
 */
export function stepIndex(steps: readonly WizardStepDef[], id: string): number {
  const at = steps.findIndex((s) => s.id === id);
  if (at >= 0) return at;
  const order = (sid: string) => ONBOARDING_STEPS.findIndex((s) => s.id === sid);
  const target = order(id);
  if (target < 0) return 0;
  let last = 0;
  steps.forEach((s, i) => { if (order(s.id) <= target) last = i; });
  return last;
}

/** Pages whose primary action is inside the page. None today; kept for a page that brings its own button. */
export const OWN_BUTTONS_STEP_IDS = new Set<string>();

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
