import React, { useEffect, useState } from 'react';
import { telemetryChoice, type AppSettings } from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { useOnboardingT } from '../../onboardingMessages.js';
import { forgetSetup } from '../../lastSetup.js';
import { useStore } from '../../store.js';
import { ThemePresetPicker } from '../ThemePresetPicker.js';
import { Toggle } from '../primitives/Toggle.js';
import { SETUP_NEKKO_SIZE, SetupNekko } from './AboutYouSteps.js';
import { localOnlyDefault, startsOffline } from './offlineDefault.js';

type CommitRef = React.MutableRefObject<(() => Promise<void | boolean>) | null>;

/**
 * What the two switches write when setup finishes. Internet on leaves the
 * default mode alone; off makes new chats start in Local only. Help out the
 * Nekko team (on unless someone said no before) records the choice through
 * `telemetryChoice`, so the terms version and install id are stored too.
 */
export function makeItYoursPatch(settings: Pick<AppSettings, 'telemetry' | 'savedModes' | 'defaultSavedModeId'>, internet: boolean, help: boolean): Partial<AppSettings> {
  const patch: Partial<AppSettings> = {};
  if (!internet) Object.assign(patch, localOnlyDefault(settings));
  const enabled = settings.telemetry?.enabled;
  if (help && enabled !== true) patch.telemetry = telemetryChoice(true);
  else if (!help && enabled !== false) patch.telemetry = telemetryChoice(false);
  return patch;
}

function Row({ title, body, on, onChange }: { title: string; body: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm text-ink-soft">{title}</div>
        <div className="text-xs text-ink-faint">{body}</div>
      </div>
      <Toggle label={title} value={on} onChange={onChange} />
    </div>
  );
}

/**
 * Setup's last page: the theme up front (a click applies it at once), and under
 * it a small quiet list of two switches, both on by default. They are applied
 * on Done. The mode switch, the palettes, Custom colors and the two switches all
 * start on the same left edge (only the mascot, title and line above are centred).
 */
export function MakeItYoursStep({ commitRef }: { commitRef: CommitRef }) {
  const t = useOnboardingT();
  const { settings, applyTheme } = useStore(useShallow((s) => ({ settings: s.settings, applyTheme: s.applyTheme })));
  const [internet, setInternet] = useState(() => !startsOffline(settings));
  // On unless the person already said no (a replayed setup keeps that).
  const [help, setHelp] = useState(() => settings?.telemetry?.enabled !== false);

  useEffect(() => {
    commitRef.current = async () => {
      const current = useStore.getState().settings;
      if (!current) return;
      const patch = makeItYoursPatch(current, internet, help);
      if (Object.keys(patch).length) useStore.setState({ settings: await window.nekko.updateSettings(patch) });
      if (!internet) forgetSetup();
    };
    return () => { commitRef.current = null; };
  }, [commitRef, internet, help]);

  if (!settings) return null;

  const update = async (patch: Partial<AppSettings>) => {
    const next = await window.nekko.updateSettings(patch);
    useStore.setState({ settings: next });
    applyTheme();
  };

  return (
    <div className="w-full">
      <div className="flex justify-center"><SetupNekko size={SETUP_NEKKO_SIZE} /></div>
      <h1 className="mt-4 text-center text-2xl font-semibold tracking-tight">{t('letsMakeYours')}</h1>
      <p className="mx-auto mt-2 max-w-md text-center text-sm leading-relaxed text-ink-soft">{t('makeYoursSub')}</p>
      <div className="mt-6">
        <ThemePresetPicker settings={settings} update={update} showLabel={false} large />
      </div>
      <div className="mt-8 flex flex-col gap-4">
        <Row title={t('netTitle')} body={t('netBody')} on={internet} onChange={setInternet} />
        {!internet && (
          <div role="status" className="text-xs leading-relaxed text-ink-soft">
            <b className="font-semibold text-ink">{t('netOff')}</b> {t('netOffDetail')}{' '}
            <button type="button" className="text-accent underline" onClick={() => setInternet(true)}>{t('keepOn')}</button>
          </div>
        )}
        <Row title={t('helpTitle')} body={t('helpBody')} on={help} onChange={setHelp} />
      </div>
    </div>
  );
}
