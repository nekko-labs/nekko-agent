import React, { useEffect, useState } from 'react';
import { WORK_USES, workProfileForUse, type AppSettings, type WorkUse } from '@nekko-agent/shared';
import { useOnboardingT, type OnboardingKey } from '../../onboardingMessages.js';
import { useStore } from '../../store.js';
import { CheckIcon } from '../../icons.js';
import { SETUP_NEKKO_SIZE, SetupNekko } from './AboutYouSteps.js';
import { seedDetailFromUses } from './seedDetail.js';

type CommitRef = React.MutableRefObject<(() => Promise<void | boolean>) | null>;

/**
 * One page about the person: a name, what they will use Nekko for (any number),
 * and whether they are familiar with AI. All optional; Continue always works. Saved on
 * Continue: `userName`, `uses`, `firstTimeAI` (the opposite of "Familiar with AI?": No means first time), and `workProfile` from the
 * first use picked, so anything that still reads it keeps working. The uses
 * also seed the detail level (see `seedDetailFromUses`).
 */
export function YouStep({ commitRef, onSubmit, onSignIn }: {
  commitRef: CommitRef;
  onSubmit: () => void;
  /** Opens Nekko Cloud's sign-in, which can bring this person's answers back. No line when absent. */
  onSignIn?: () => void;
}) {
  const t = useOnboardingT();
  const initial = useStore((s) => s.settings);
  const [name, setName] = useState(initial?.userName ?? '');
  const [uses, setUses] = useState<WorkUse[]>(() => initial?.uses ?? []);
  // "Familiar with AI?": true for Yes. Stored as `firstTimeAI`, which is its opposite, so what reads it keeps its meaning.
  const [familiar, setFamiliar] = useState<boolean | undefined>(() => familiarFromFirstTime(initial?.firstTimeAI));
  // The uses already saved: a replay that keeps them keeps the What shows choices made since.
  const [savedUses] = useState<readonly WorkUse[]>(() => initial?.uses ?? []);
  const trimmed = name.trim();

  useEffect(() => {
    commitRef.current = async () => {
      const patch: Partial<AppSettings> = { userName: trimmed.slice(0, 60), uses: uses, firstTimeAI: firstTimeFromFamiliar(familiar) };
      if (uses.length) patch.workProfile = workProfileForUse(uses[0]);
      useStore.setState({ settings: await window.nekko.updateSettings(patch) });
      if (!sameUses(uses, savedUses)) await seedDetailFromUses(uses);
    };
    return () => { commitRef.current = null; };
  }, [commitRef, trimmed, uses, familiar, savedUses]);

  const toggle = (use: WorkUse) => setUses((list) => (list.includes(use) ? list.filter((u) => u !== use) : [...list, use]));

  return (
    <div className="flex w-full flex-col items-center">
      <SetupNekko size={SETUP_NEKKO_SIZE} happy={!!trimmed} />
      <h1 className="mt-5 text-center text-2xl font-semibold tracking-tight"><label htmlFor="setup-name">{t('name')}</label></h1>
      {/* The heading and the mascot stay centred; the name field and everything under it share one left edge. */}
      <div className="w-full max-w-md text-left">
        <input
          id="setup-name"
          className="input mt-5 h-12 w-full text-center text-lg font-medium"
          autoComplete="given-name"
          placeholder={t('namePlaceholder')}
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') onSubmit(); }}
          autoFocus
        />
        <p id="setup-uses" className="mt-8 text-sm font-medium text-ink-soft">{t('usesLead')}</p>
        <div role="group" aria-labelledby="setup-uses" className="mt-3 flex flex-wrap justify-start gap-2">
          {WORK_USES.map((use) => {
            const on = uses.includes(use);
            return (
              <button
                key={use}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(use)}
                className="setup-chip"
              >
                {on && <CheckIcon aria-hidden="true" className="h-3.5 w-3.5" />}
                {t(`use.${use}` as OnboardingKey)}
              </button>
            );
          })}
        </div>
        <p id="setup-first" className="mt-8 text-sm font-medium text-ink-soft">{t('firstTime')}</p>
        <div role="radiogroup" aria-labelledby="setup-first" className="mt-3 flex flex-wrap justify-start gap-2">
          {([[true, 'firstYes'], [false, 'firstNo']] as const).map(([value, key]) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={familiar === value}
              onClick={() => setFamiliar(familiar === value ? undefined : value)}
              className="setup-chip"
            >
              {familiar === value && <CheckIcon aria-hidden="true" className="h-3.5 w-3.5" />}
              {t(key)}
            </button>
          ))}
        </div>
        {/* Last, after the questions, on the left: an outlined Sign in, so it reads as a button that starts its own flow. */}
        {onSignIn && (
          <p className="mt-8 flex items-center gap-2 text-sm text-ink-soft">
            {t('haveAccount')}
            <button type="button" className="btn btn-outline py-0.5 text-xs" onClick={onSignIn}>{t('signIn')}</button>
          </p>
        )}
      </div>
    </div>
  );
}

/** "Familiar with AI?" is asked the other way round from what is stored: Yes means not the first time. Unanswered stays unanswered. */
export const familiarFromFirstTime = (firstTime: boolean | undefined): boolean | undefined => (firstTime === undefined ? undefined : !firstTime);
export const firstTimeFromFamiliar = (familiar: boolean | undefined): boolean | undefined => (familiar === undefined ? undefined : !familiar);

/** The same uses, in any order. */
export function sameUses(a: readonly WorkUse[], b: readonly WorkUse[]): boolean {
  return a.length === b.length && a.every((u) => b.includes(u));
}
