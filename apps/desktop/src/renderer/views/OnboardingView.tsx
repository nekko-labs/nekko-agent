import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  onboardingSteps,
  wizardTransition,
  type WizardState,
} from '../components/onboarding/onboardingMachine.js';
import { TermsLine, WelcomeStep } from '../components/onboarding/WelcomeStep.js';
import { UpdatesStep, SetupCloudSignIn } from '../components/onboarding/UpdatesStep.js';
import { YouStep } from '../components/onboarding/YouStep.js';
import { WelcomeBackStep } from '../components/onboarding/WelcomeBackStep.js';
import { restoreSetupAnswers, saveSetupAnswers } from '../components/onboarding/setupAnswers.js';
import { SetupNekko } from '../components/onboarding/AboutYouSteps.js';
import { LocalModelsStep } from '../components/onboarding/LocalModelsStep.js';
import { CloudModelsStep, useModelsNextLabel } from '../components/onboarding/CloudModelsStep.js';
import { ModelsSetupStep } from '../components/onboarding/ModelsSetupStep.js';
import { ImportStep } from '../components/onboarding/ImportStep.js';
import { MakeItYoursStep } from '../components/onboarding/MakeItYoursStep.js';
import { findChatExportInDownloads } from '../components/onboarding/chatExport.js';
import { LanguagePicker } from '../components/LanguagePicker.js';
import { useOnboardingT } from '../onboardingMessages.js';
import { themeModePatch } from '../themeMode.js';

export function OnboardingView() {
  const t = useOnboardingT();
  const { settings, setOnboardingOpen } = useStore(useShallow((s) => ({ settings: s.settings, setOnboardingOpen: s.setOnboardingOpen })));
  // A chat export found in Downloads; the Your old chats page only exists while there is one.
  const [exportFile, setExportFile] = useState<string | null>(null);
  const restored = !!settings?.onboarding?.restored;
  const steps = onboardingSteps(!!exportFile, restored);
  // The page is held by id, so it stays put when Your old chats appears or goes.
  const [stepId, setStepId] = useState(() => {
    const raw = useStore.getState().settings?.onboarding?.step;
    const saved = raw ? currentStepId(raw) : undefined;
    return saved && onboardingSteps(true).some((s) => s.id === saved) ? saved : 'welcome';
  });
  const [signIn, setSignIn] = useState<'welcome' | 'account' | null>(null);
  const [restoring, setRestoring] = useState(false);
  const cloudNextLabel = useModelsNextLabel();
  const index = Math.max(0, steps.findIndex((s) => s.id === stepId));
  const stepsRef = useRef<Record<string, 'done' | 'skipped'>>({});
  const runningRef = useRef(false);
  // A replay remounts setup; the old instance's late save must not overwrite the new one's page.
  // Set in the effect too: StrictMode runs cleanup once before the real mount.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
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
      });
    }
    let live = true;
    void findChatExportInDownloads().then((file) => { if (live) setExportFile(file); });
    return () => { live = false; };
  }, []);

  /** Writes the outcomes and where setup is, so quitting part way resumes on the same page. */
  const persist = useCallback(
    async (outcomes: Record<string, 'done' | 'skipped'>, complete: boolean, resumeAt?: string) => {
      if (!mountedRef.current) return useStore.getState().settings;
      const prev = useStore.getState().settings?.onboarding;
      const { step: _step, ...rest } = prev ?? { version: ONBOARDING_VERSION };
      const onboarding: OnboardingState = {
        ...rest,
        version: ONBOARDING_VERSION,
        steps: outcomes,
        ...(complete ? { completedAt: Date.now() } : resumeAt ? { step: resumeAt } : {}),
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

  const back = useCallback(() => {
    if (runningRef.current || index === 0) return;
    const { state } = wizardTransition({ index, steps: stepsRef.current }, { type: 'back' }, steps);
    const id = steps[state.index].id;
    setStepId(id);
    void persist(stepsRef.current, false, id);
  }, [index, steps, persist]);

  /** Dots only lead back to pages already passed. */
  const goTo = useCallback(
    (i: number) => {
      if (runningRef.current || i >= index) return;
      const id = steps[i].id;
      setStepId(id);
      void persist(stepsRef.current, false, id);
    },
    [index, steps, persist],
  );

  const advance = useCallback(
    async (type: 'next' | 'skipStep') => {
      if (runningRef.current) return;
      runningRef.current = true;
      try {
        // A page with something to apply on confirm (the You page saves the answers)
        // does it before setup moves on. A page answers false to stay put.
        if (type === 'next' && (await stepCommitRef.current?.()) === false) return;
        const prev: WizardState = { index, steps: stepsRef.current };
        const { state, complete } = wizardTransition(prev, { type }, steps);
        stepsRef.current = state.steps;
        const nextId = steps[state.index].id;
        const saved = await persist(state.steps, complete, nextId);
        // Replaced by a replay while saving: the new setup owns the page and the close.
        if (!mountedRef.current) return;
        if (complete) {
          void saveSetupAnswers(saved);
          // The last page opens the first chat.
          close(() => void useStore.getState().newChat());
        } else {
          setStepId(nextId);
        }
      } finally {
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
    try {
      const { state } = wizardTransition({ index, steps: stepsRef.current }, { type: 'next' }, steps);
      stepsRef.current = state.steps;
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
      if (mountedRef.current) setStepId(nextId);
    } finally {
      runningRef.current = false;
    }
  }, [next, index, steps]);

  /** Signed in from Updates: the account's answers come first (a few seconds at most), then You says welcome back or asks. */
  const signedIn = async () => {
    if (stepId !== 'updates' || runningRef.current) return;
    runningRef.current = true;
    setRestoring(true);
    await restoreSetupAnswers();
    runningRef.current = false;
    if (!mountedRef.current) return;
    try { await next(); } finally { setRestoring(false); }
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
        nextLabel={step.id === 'cloud' && !isLast ? cloudNextLabel : t(isLast ? 'doneButton' : step.id === 'welcome' ? 'start' : step.id === 'you' ? (restored ? 'setUpComputer' : 'continue') : 'next')}
        showSkipStep={SKIPPABLE_STEP_IDS.has(step.id)}
        skipLabel={step.id === 'import' ? t('skip') : undefined}
        showNext={!OWN_BUTTONS_STEP_IDS.has(step.id)}
        corner={
          step.id === 'welcome' ? <LanguagePicker id="setup-language" />
            : step.id === 'updates' && !restoring ? <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => setSignIn('account')}>{t('haveAccount')}</button>
              : undefined
        }
        legal={step.id === 'welcome' ? <TermsLine /> : undefined}
        wide={WIDE_STEP_IDS.has(step.id)}
      >
        {step.id === 'welcome' && <WelcomeStep />}
        {step.id === 'updates' && restoring && (
          <div className="flex w-full flex-col items-center">
            <SetupNekko size={48} />
            <p role="status" className="mt-5 text-sm text-ink-soft">{t('gettingAnswers')}</p>
          </div>
        )}
        {step.id === 'updates' && !restoring && <UpdatesStep onContinue={() => void next()} onNotNow={() => void skipStep()} onCreateAccount={() => setSignIn('welcome')} />}
        {step.id === 'you' && restored && <WelcomeBackStep />}
        {step.id === 'you' && !restored && <YouStep commitRef={stepCommitRef} onSubmit={() => void next()} />}
        {step.id === 'models' && <LocalModelsStep commitRef={stepCommitRef} uses={settings.uses} />}
        {step.id === 'cloud' && <CloudModelsStep commitRef={stepCommitRef} />}
        {step.id === 'setup' && <ModelsSetupStep commitRef={stepCommitRef} />}
        {step.id === 'import' && <ImportStep file={exportFile} />}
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
