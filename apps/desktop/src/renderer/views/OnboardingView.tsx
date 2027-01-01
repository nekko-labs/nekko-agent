import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { OnboardingState } from '@nekko-agent/shared';
import { ONBOARDING_TERMS_VERSION, ONBOARDING_VERSION } from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../store.js';
import { WizardShell } from '../components/onboarding/WizardShell.js';
import {
  OWN_BUTTONS_STEP_IDS,
  SKIPPABLE_STEP_IDS,
  WIDE_STEP_IDS,
  currentStepId,
  stepIndex,
  onboardingSteps,
  wizardTransition,
  type WizardState,
} from '../components/onboarding/onboardingMachine.js';
import { TermsLine, WelcomeStep } from '../components/onboarding/WelcomeStep.js';
import { SetupCloudSignIn } from '../components/onboarding/UpdatesOffer.js';
import { YouStep } from '../components/onboarding/YouStep.js';
import { WelcomeBackStep } from '../components/onboarding/WelcomeBackStep.js';
import { restoreSetupAnswers, saveSetupAnswers } from '../components/onboarding/setupAnswers.js';
import { SETUP_NEKKO_SIZE, SetupNekko } from '../components/onboarding/AboutYouSteps.js';
import { LocalModelsStep } from '../components/onboarding/LocalModelsStep.js';
import { CloudModelsStep, useModelsNextLabel } from '../components/onboarding/CloudModelsStep.js';
import { ModelsSetupStep } from '../components/onboarding/ModelsSetupStep.js';
import { ImportStep } from '../components/onboarding/ImportStep.js';
import { MakeItYoursStep } from '../components/onboarding/MakeItYoursStep.js';
import { LanguagePicker } from '../components/LanguagePicker.js';
import { useOnboardingT } from '../onboardingMessages.js';
import { themeModePatch } from '../themeMode.js';

export function OnboardingView({ onCovers }: {
  /** Setup is on screen, over the rest of the app: the app keeps what is behind it out of reach until it goes. */
  onCovers?: (covers: boolean) => void;
}) {
  const t = useOnboardingT();
  const { settings, setOnboardingOpen } = useStore(useShallow((s) => ({ settings: s.settings, setOnboardingOpen: s.setOnboardingOpen })));
  const restored = !!settings?.onboarding?.restored;
  const steps = onboardingSteps(restored);
  // The page is held by id, so it stays put when Make it yours drops out after a restore.
  const [stepId, setStepId] = useState(() => {
    // Pages setup no longer has resume on the page that replaced them (`currentStepId`).
    const raw = useStore.getState().settings?.onboarding?.step;
    const saved = raw ? currentStepId(raw) : undefined;
    return saved && onboardingSteps().some((s) => s.id === saved) ? saved : 'welcome';
  });
  const [signIn, setSignIn] = useState<'account' | null>(null);
  const [restoring, setRestoring] = useState(false);
  // A page still loading (Models looking at this computer, Setting up getting ready) hides the buttons until it is done.
  const [pageBusy, setPageBusy] = useState(false);
  // The last press could not be saved: setup stays on its page, answers kept, and says so until the next try.
  const [savingPage, setSavingPage] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const cloudNextLabel = useModelsNextLabel();
  const index = stepIndex(steps, stepId);
  const stepsRef = useRef<Record<string, 'done' | 'skipped'>>({});
  const runningRef = useRef(false);
  // A replay remounts setup; the old instance's late save must not overwrite the new one's page.
  // Set in the effect too: StrictMode runs cleanup once before the real mount.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  // Told from here, not from App's own flag: if setup itself fails to draw, the app behind it stays usable.
  useLayoutEffect(() => {
    onCovers?.(true);
    return () => onCovers?.(false);
  }, [onCovers]);
  // The current step's confirm action, if it registered one.
  const stepCommitRef = useRef<(() => Promise<void | boolean>) | null>(null);

  // Seed the in-memory outcome map once on mount; do not read the store during
  // render (it can be stale or missing in SSR/strict mode).
  useEffect(() => {
    const { settings: current, applyTheme } = useStore.getState();
    const onboarding = current?.onboarding;
    stepsRef.current = onboarding?.steps ? { ...onboarding.steps } : {};
    // A fresh install's setup opens in Dark (Make it yours can switch back);
    // a replayed setup, or a theme already chosen, keeps the look as it is.
    if (current && current.theme === 'system' && !onboarding?.completedAt && !onboarding?.steps) {
      const prefersDark = !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
      void window.nekko.updateSettings(themeModePatch(current, 'dark', prefersDark)).then((next) => {
        useStore.setState({ settings: next });
        applyTheme();
      }).catch(() => { /* the look can be picked again on Make it yours */ });
    }
  }, []);

  /** Writes the outcomes and where setup is, so quitting part way resumes on the same page. */
  const persist = useCallback(
    async (outcomes: Record<string, 'done' | 'skipped'>, complete: boolean, resumeAt?: string) => {
      if (!mountedRef.current) return useStore.getState().settings;
      const prev = useStore.getState().settings?.onboarding;
      const { step: _step, ...rest } = prev ?? { version: ONBOARDING_VERSION };
      // Finishing queues the Nekko Cloud updates pop-up for the main screen, once: not again on a
      // replay, and not for someone whose sign-in brought their answers back or who gave an email.
      const offer = !rest.cloudOffer && !rest.restored && !useStore.getState().settings?.userEmail?.trim() ? ({ cloudOffer: 'pending' } as const) : {};
      const onboarding: OnboardingState = {
        ...rest,
        version: ONBOARDING_VERSION,
        steps: outcomes,
        ...(complete ? { completedAt: Date.now(), ...offer } : resumeAt ? { step: resumeAt } : {}),
      };
      const next = await window.nekko.updateSettings({ onboarding });
      useStore.setState({ settings: next });
      return next;
    },
    [],
  );

  const close = useCallback(
    (after?: () => void) => {
      setOnboardingOpen(false);
      after?.();
    },
    [setOnboardingOpen],
  );

  /** Going back only saves where to resume. If that fails nothing is lost: the next Next saves it all again. */
  const rememberPage = useCallback((id: string) => {
    persist(stepsRef.current, false, id).catch(() => {});
  }, [persist]);

  const back = useCallback(() => {
    if (runningRef.current || index === 0) return;
    const { state } = wizardTransition({ index, steps: stepsRef.current }, { type: 'back' }, steps);
    const id = steps[state.index].id;
    setSaveFailed(false);
    setStepId(id);
    rememberPage(id);
  }, [index, steps, rememberPage]);

  /** Dots only lead back to pages already passed. */
  const goTo = useCallback(
    (i: number) => {
      if (runningRef.current || i >= index) return;
      const id = steps[i].id;
      setSaveFailed(false);
      setStepId(id);
      rememberPage(id);
    },
    [index, steps, rememberPage],
  );

  const advance = useCallback(
    async (type: 'next' | 'skipStep') => {
      if (runningRef.current) return;
      runningRef.current = true;
      setSaveFailed(false);
      try {
        // A page with something to apply on confirm (the You page saves the answers)
        // does it before setup moves on. A page answers false to stay put.
        if (type === 'next' && (await stepCommitRef.current?.()) === false) return;
        const prev: WizardState = { index, steps: stepsRef.current };
        const { state, complete } = wizardTransition(prev, { type }, steps);
        const nextId = steps[state.index].id;
        setSavingPage(true);
        const saved = await persist(state.steps, complete, nextId);
        stepsRef.current = state.steps;
        // Replaced by a replay while saving: the new setup owns the page and the close.
        if (!mountedRef.current) return;
        if (complete) {
          void saveSetupAnswers(saved);
          // The last page opens the first chat.
          close(() => void useStore.getState().newChat());
        } else {
          setStepId(nextId);
        }
      } catch {
        if (mountedRef.current) setSaveFailed(true);
      } finally {
        setSavingPage(false);
        runningRef.current = false;
      }
    },
    [index, steps, persist, close],
  );
  const next = useCallback(() => advance('next'), [advance]);
  const skipStep = useCallback(() => advance('skipStep'), [advance]);

  /** Hello's Let's go agrees to the Terms and Privacy policy: the version and time are stored with setup's state. */
  // One write holds both the agreement and the next page: saving settings can
  // remount setup, and a remount opens on the saved page, so it must already
  // be the next one (before, the first click only saved the Terms).
  const agreeAndStart = useCallback(async () => {
    if (runningRef.current) return;
    const prev = useStore.getState().settings?.onboarding ?? { version: ONBOARDING_VERSION };
    if (prev.terms?.version === ONBOARDING_TERMS_VERSION) { await next(); return; }
    runningRef.current = true;
    setSaveFailed(false);
    try {
      const { state } = wizardTransition({ index, steps: stepsRef.current }, { type: 'next' }, steps);
      const nextId = steps[state.index].id;
      const { step: _step, ...rest } = prev;
      const onboarding: OnboardingState = {
        ...rest,
        version: ONBOARDING_VERSION,
        steps: state.steps,
        step: nextId,
        terms: { version: ONBOARDING_TERMS_VERSION, at: Date.now() },
      };
      useStore.setState({ settings: await window.nekko.updateSettings({ onboarding }) });
      stepsRef.current = state.steps;
      if (mountedRef.current) setStepId(nextId);
    } catch {
      if (mountedRef.current) setSaveFailed(true);
    } finally {
      runningRef.current = false;
    }
  }, [next, index, steps]);

  /**
   * Signed in from You: the account's answers come first (a few seconds at most). If they came, this page
   * turns into "Welcome back" (and Make it yours drops out); if there were none, it asks its questions as before.
   */
  const signedIn = async () => {
    if (stepId !== 'you' || runningRef.current) return;
    runningRef.current = true;
    setRestoring(true);
    try { await restoreSetupAnswers(); } finally {
      runningRef.current = false;
      if (mountedRef.current) setRestoring(false);
    }
  };

  if (!settings) return null;
  const step = steps[index];
  const isLast = index === steps.length - 1;

  return (
    <>
      <WizardShell
        steps={steps}
        index={index}
        onBack={back}
        onNext={step.id === 'welcome' ? () => void agreeAndStart() : () => void next()}
        onSkipStep={() => void skipStep()}
        onGoTo={goTo}
        nextLabel={step.id === 'cloud' && !isLast ? cloudNextLabel : t(isLast ? 'doneButton' : step.id === 'welcome' ? 'start' : step.id === 'you' && restored ? 'setUpComputer' : 'next')}
        showSkipStep={SKIPPABLE_STEP_IDS.has(step.id)}
        showNext={!OWN_BUTTONS_STEP_IDS.has(step.id)}
        corner={step.id === 'welcome' ? <LanguagePicker id="setup-language" /> : undefined}
        legal={step.id === 'welcome' ? <TermsLine /> : undefined}
        wide={WIDE_STEP_IDS.has(step.id)}
        error={saveFailed ? t('saveFailed') : undefined}
        navHidden={pageBusy || (step.id === 'you' && restoring)}
      >
        {step.id === 'welcome' && <WelcomeStep />}
        {step.id === 'you' && restoring && (
          <div className="flex w-full flex-col items-center">
            <SetupNekko size={SETUP_NEKKO_SIZE} />
            <p role="status" className="mt-5 text-sm text-ink-soft">{t('gettingAnswers')}</p>
          </div>
        )}
        {step.id === 'you' && !restoring && restored && <WelcomeBackStep />}
        {step.id === 'you' && !restoring && !restored && <YouStep commitRef={stepCommitRef} onSubmit={() => void next()} onSignIn={() => setSignIn('account')} />}
        {step.id === 'models' && <LocalModelsStep commitRef={stepCommitRef} uses={settings.uses} onBusy={setPageBusy} />}
        {step.id === 'cloud' && <CloudModelsStep commitRef={stepCommitRef} />}
        {step.id === 'setup' && <ModelsSetupStep savingPage={savingPage} commitRef={stepCommitRef} onBusy={setPageBusy} />}
        {step.id === 'import' && <ImportStep />}
        {step.id === 'look' && <MakeItYoursStep commitRef={stepCommitRef} />}
      </WizardShell>
      {signIn && (
        <SetupCloudSignIn
          start={signIn}
          onClose={() => setSignIn(null)}
          onSignedIn={() => void signedIn()}
        />
      )}
    </>
  );
}
