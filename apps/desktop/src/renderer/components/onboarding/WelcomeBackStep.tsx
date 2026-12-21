import React from 'react';
import { findThemePreset, themePresetOf } from '@nekko-agent/shared';
import { CheckIcon } from '../../icons.js';
import { useT } from '../../i18n.js';
import { useOnboardingT, type OnboardingKey } from '../../onboardingMessages.js';
import { useStore } from '../../store.js';
import { SETUP_NEKKO_SIZE, SetupNekko } from './AboutYouSteps.js';
import { OFFLINE_MODE_ID } from './MakeItYoursStep.js';

/** In You's place after signing in brought the account's answers back (#4621): what came, then on to this computer's models. */
export function WelcomeBackStep() {
  const t = useOnboardingT();
  const tr = useT();
  const settings = useStore((s) => s.settings);
  const name = settings?.userName?.trim();
  const you = [name, settings?.uses?.map((use) => t(`use.${use}` as OnboardingKey)).join(', ')].filter(Boolean).join(' · ');
  const preset = findThemePreset(themePresetOf(settings));
  const rows = [
    you && [t('restoredYou'), you],
    preset && [tr('settings.theme'), preset.familyLabel ?? preset.label],
    settings?.defaultSavedModeId === OFFLINE_MODE_ID && [t('netTitle'), t('netOff')],
  ].filter((row): row is string[] => !!row);
  return (
    <div className="flex w-full flex-col items-center">
      <SetupNekko size={SETUP_NEKKO_SIZE} happy />
      <h1 className="mt-5 text-center text-2xl font-semibold tracking-tight">{name ? t('welcomeBackName', { name }) : t('welcomeBack')}</h1>
      <p className="mt-2 max-w-md text-center text-sm leading-relaxed text-ink-soft">{t('welcomeBackSub')}</p>
      <ul className="mt-8 flex w-full max-w-sm flex-col gap-4">
        {rows.map(([title, detail]) => (
          <li key={title} className="flex items-start gap-3">
            <CheckIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
            <div className="min-w-0">
              <div className="text-sm font-medium">{title}</div>
              <div className="text-xs text-ink-faint">{detail}</div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
