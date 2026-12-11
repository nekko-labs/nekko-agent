import React, { useEffect, useState } from 'react';
import { WORK_USES, workProfileForUse, type AppSettings, type WorkUse } from '@nekko-agent/shared';
import { useOnboardingT, type OnboardingKey } from '../../onboardingMessages.js';
import { useStore } from '../../store.js';
import { SetupNekko } from './AboutYouSteps.js';
import { seedDetailFromUses } from './seedDetail.js';

type CommitRef = React.MutableRefObject<(() => Promise<void | boolean>) | null>;

/**
 * One page about the person: a name, what they will use Nekko for (any number),
 * and whether AI is new to them. All optional; Continue always works. Saved on
 * Continue: `userName`, `uses`, `firstTimeAI`, and `workProfile` from the
 * first use picked, so anything that still reads it keeps working. The uses
 * also seed the detail level (see `seedDetailFromUses`).
 */
export function YouStep({ commitRef, onSubmit }: { commitRef: CommitRef; onSubmit: () => void }) {
  const t = useOnboardingT();
  const initial = useStore((s) => s.settings);
  const [name, setName] = useState(initial?.userName ?? '');
  const [uses, setUses] = useState<WorkUse[]>(() => initial?.uses ?? []);
  const [first, setFirst] = useState<boolean | undefined>(initial?.firstTimeAI);
  // The uses already saved: a replay that keeps them keeps the What shows choices made since.
  const [savedUses] = useState<readonly WorkUse[]>(() => initial?.uses ?? []);
  const trimmed = name.trim();

  useEffect(() => {
    commitRef.current = async () => {
      const patch: Partial<AppSettings> = { userName: trimmed.slice(0, 60), uses: uses, firstTimeAI: first };
      if (uses.length) patch.workProfile = workProfileForUse(uses[0]);
      useStore.setState({ settings: await window.nekko.updateSettings(patch) });
      if (!sameUses(uses, savedUses)) await seedDetailFromUses(uses);
    };
    return () => { commitRef.current = null; };
  }, [commitRef, trimmed, uses, first, savedUses]);

  const toggle = (use: WorkUse) => setUses((list) => (list.includes(use) ? list.filter((u) => u !== use) : [...list, use]));

  return (
    <div className="flex w-full flex-col items-center">
      <SetupNekko size={64} happy={!!trimmed} />
      <h1 className="mt-5 text-center text-2xl font-semibold tracking-tight"><label htmlFor="setup-name">{t('name')}</label></h1>
      <input
        id="setup-name"
        className="input mt-5 h-12 w-full max-w-sm text-center text-lg font-medium"
        autoComplete="given-name"
        placeholder={t('namePlaceholder')}
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') onSubmit(); }}
        autoFocus
      />
      <p id="setup-uses" className="mt-8 text-sm font-medium text-ink-soft">{t('usesLead')}</p>
      <div role="group" aria-labelledby="setup-uses" className="mt-3 flex flex-wrap justify-center gap-2">
        {WORK_USES.map((use) => {
          const on = uses.includes(use);
          return (
            <button
              key={use}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(use)}
              className={`btn ${on ? 'bg-accent-soft text-accent' : 'btn-ghost'}`}
            >
              {t(`use.${use}` as OnboardingKey)}
            </button>
          );
        })}
      </div>
      <p id="setup-first" className="mt-8 text-sm font-medium text-ink-soft">{t('firstTime')}</p>
      <div role="radiogroup" aria-labelledby="setup-first" className="mt-3 flex flex-wrap justify-center gap-2">
        {([[true, 'firstYes'], [false, 'firstNo']] as const).map(([value, key]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={first === value}
            onClick={() => setFirst(first === value ? undefined : value)}
            className={`btn ${first === value ? 'bg-accent-soft text-accent' : 'btn-ghost'}`}
          >
            {t(key)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The same uses, in any order. */
export function sameUses(a: readonly WorkUse[], b: readonly WorkUse[]): boolean {
  return a.length === b.length && a.every((u) => b.includes(u));
}
