import { useState } from 'react';
import { ONBOARDING_VERSION, type AppSettings } from '@nekko-agent/shared';
import { useStore, viewEnabled, type DevState } from '../../store.js';
import { EXPERIMENTAL_FLAGS, saveSettings } from '../../settingsIndex.js';
import { SettingRow, SettingsSection } from '../SettingsSection.js';
import { SettingsPanel } from '../SettingsPanel.js';
import { CompassIcon, RocketIcon, SparkleIcon, SlidersIcon, WandIcon } from '../../icons.js';
import { Toggle } from '../primitives/Toggle.js';
import { StatusDot } from '../primitives/Badge.js';
import { resetPatch } from '../onboarding/onboardingReplay.js';
import { isBillingState } from '../cloud/fakeBilling.js';
import { openSettingsPage } from '../../settingsPage.js';
import { changedFlagCount, DEV_STATES, flagChanged, flagsResetPatch, REPLAY_STEPS } from './developerPage.js';
import { FIRST_VISITS, setAllSeen, type FirstVisit } from './firstVisits.js';

/** Write `patch` now and offer Undo, which writes `undo` back. */
async function saveWithUndo(patch: Partial<AppSettings>, undo: Partial<AppSettings>, message: string) {
  await saveSettings(patch);
  useStore.getState().pushToast('info', message, { action: { label: 'Undo', run: () => void saveSettings(undo) } });
}

/** Show a state's screen. It lives only in this window: Restore or a reload ends it. */
function openState(state: DevState) {
  const { setDevState, newChat, openModelsSection, pushToast } = useStore.getState();
  setDevState(state);

  if (isBillingState(state)) openSettingsPage('plan');
  else if (state === 'firstChat') {
    // No chat to show: end the state rather than leave the pill claiming one.
    void newChat().catch((e: Error) => {
      // Unless another state was opened meanwhile.
      if (useStore.getState().devState === 'firstChat') setDevState(null);
      pushToast('error', e.message);
    });
  }
  // The guided screen sits in the Local section, below the cloud list.
  else openModelsSection('local');
}

/** One row per introduction. Replay opens the page as a first visit; one that waits for its tool is only reset. */
function FirstVisits({ settings }: { settings: AppSettings }) {
  const [, redraw] = useState(0);
  const change = async (work: () => void | Promise<void>) => {
    try { await work(); } catch (e) { useStore.getState().pushToast('error', (e as Error).message); }
    redraw((n) => n + 1);
  };
  const seen = FIRST_VISITS.filter((v) => v.seen());
  const resetAll = () => change(async () => {
    await setAllSeen(seen, false);
    useStore.getState().pushToast('info', 'Every introduction shows again.', { action: { label: 'Undo', run: () => void change(() => setAllSeen(seen, true)) } });
  });
  const replay = (v: FirstVisit, view: NonNullable<FirstVisit['view']>) => change(async () => {
    await v.setSeen(false);
    useStore.getState().setView(view);
  });

  return (
    <SettingsSection
      id="dev-first-visits"
      title="First visits"
      help="See a page's introduction again, as someone new would. Your files, models and computers stay."
      actions={<button type="button" className="btn btn-ghost py-1 text-xs" disabled={seen.length === 0} onClick={() => void resetAll()}>Reset all</button>}
    >
      <SettingRow
        title="Models"
        detail="Its guided start shows until a model is on this computer, so Replay simulates it."
        control={<button type="button" className="btn btn-ghost py-1 text-xs" aria-label="Replay Models" onClick={() => openState('firstLocalModel')}>Replay</button>}
      />
      {FIRST_VISITS.map((v) => {
        const { view } = v;
        const off = !!view && !viewEnabled(view, settings);
        const isSeen = v.seen();
        return (
          <SettingRow
            key={v.id}
            data-first-visit={v.id}
            title={v.title}
            disabled={off}
            detail={off ? 'Turn it on under Experimental first.' : v.when}
            control={
              <>
                <span className="text-2xs text-ink-faint">{isSeen ? 'Seen' : 'Not seen yet'}</span>
                {view
                  ? <button type="button" className="btn btn-ghost py-1 text-xs" aria-label={`Replay ${v.title}`} disabled={off} onClick={() => void replay(v, view)}>Replay</button>
                  : <button type="button" className="btn btn-ghost py-1 text-xs" aria-label={`Reset ${v.title}`} disabled={!isSeen} onClick={() => void change(() => v.setSeen(false))}>Reset</button>}
              </>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

/**
 * Settings > Developer (issue #4404, option A): replay or reset setup, the
 * experimental flags, hard-to-reach screens, and the developer switches.
 * Every build shows it.
 */
export function DeveloperSettings({ settings }: { settings: AppSettings }) {
  const [step, setStep] = useState<string>(REPLAY_STEPS[0].id);
  const devState = useStore((s) => s.devState);
  const changed = changedFlagCount(settings);

  const resetSetup = () => {
    // An install from before setup existed has no state: Undo writes an empty one, which opens setup no more than none did.
    const prev = settings.onboarding ?? { version: ONBOARDING_VERSION };
    void saveWithUndo(resetPatch(), { onboarding: prev }, 'Setup reset. It opens at the next launch.');
  };

  const resetFlags = () => {
    void saveWithUndo(flagsResetPatch(settings), { experimental: { ...settings.experimental } }, 'Experimental flags back to off.');
  };

  return (
    <div className="settings-panels">
      <SettingsPanel id="setup" title="Setup" Icon={RocketIcon} openByDefault>
        <SettingsSection id="dev-setup" title="Setup" help="Replay first-run setup from any page, or reset it.">
          <SettingRow
            title="Replay setup from"
            detail="Keeps the theme and the accepted Terms. Pages still do their real work when confirmed."
            control={
              <>
                <select id="dev-replay-step" aria-label="Replay setup from" className="quiet-field w-[160px] py-1" value={step} onChange={(e) => setStep(e.target.value)}>
                  {REPLAY_STEPS.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                </select>
                <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void useStore.getState().replayOnboarding(step)}>Replay</button>
              </>
            }
          />
          <SettingRow
            title="Reset setup"
            detail="The next launch opens setup from the start and asks for the Terms again. Your answers and models stay."
            control={<button type="button" className="btn btn-ghost py-1 text-xs" onClick={resetSetup}>Reset</button>}
          />
        </SettingsSection>
      </SettingsPanel>

      <SettingsPanel id="first-visits" title="First visits" Icon={SparkleIcon}>
        <FirstVisits settings={settings} />
      </SettingsPanel>

      <SettingsPanel id="experiments" title="Experimental" Icon={WandIcon} line={changed > 0 ? `${changed} on` : undefined}>
        <SettingsSection
          id="experimental"
          title="Experimental"
          help="In-progress surfaces, kept out of the sidebar until you switch them on."
          actions={<button type="button" className="btn btn-ghost py-1 text-xs" disabled={changed === 0} onClick={resetFlags}>Reset all</button>}
        >
          {EXPERIMENTAL_FLAGS.map((f) => {
            const on = flagChanged(settings, f.key);
            return (
              <SettingRow
                key={f.key}
                title={f.label}
                detail={f.desc}
                control={
                  <>
                    {on && <span className="inline-flex items-center gap-1 text-2xs text-warning-text"><StatusDot tone="warning" size={6} />Changed</span>}
                    <Toggle value={on} label={f.label} onChange={(v) => void saveSettings({ experimental: { ...settings.experimental, [f.key]: v } })} />
                  </>
                }
              />
            );
          })}
        </SettingsSection>
      </SettingsPanel>

      <SettingsPanel id="states" title="Open a state" Icon={CompassIcon}>
        <SettingsSection
          id="dev-states"
          title="Open a state"
          help="Show a screen that is hard to reach once used. Nothing is saved; Restore or a reload ends it."
          actions={devState && <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => useStore.getState().setDevState(null)}>Restore</button>}
        >
          <div className="flex flex-wrap items-center gap-2 py-(--q-inline)">
            {DEV_STATES.map((s) => (
              <button key={s.id} type="button" className="btn btn-ghost py-1 text-xs" aria-pressed={devState === s.id} onClick={() => openState(s.id)}>{s.label}</button>
            ))}
          </div>
          <p className="text-xs text-ink-faint">First local model shows the guided screen whatever is installed. Downloads started from it are real. The billing states open Plan and billing with a pretend account and made-up prices: every button works, and nothing is charged or sent.</p>
        </SettingsSection>
      </SettingsPanel>

      {/* Literal aria-labels, as Settings had them, so click reports keep these names (click-labels.mjs). */}
      <SettingsPanel id="controls" title="Controls" Icon={SlidersIcon}>
        <SettingsSection id="developer-controls" title="Controls">
          <SettingRow
            title="Show server controls"
            detail="Desktop only. Agent and model server toggles and Restart server in the title bar."
            control={<button type="button" role="switch" aria-label="Show server controls" aria-checked={settings.developer?.serverControls === true} className="quiet-switch" onClick={() => void saveSettings({ developer: { ...settings.developer, serverControls: settings.developer?.serverControls !== true } })} />}
          />
          <SettingRow
            title="Show model-switch token notice"
            detail="Estimate the next turn's input tokens when you change the model or effort in a chat."
            control={<button type="button" role="switch" aria-label="Show model-switch token notice" aria-checked={settings.developer?.showContextChangeNotice !== false} className="quiet-switch" onClick={() => void saveSettings({ developer: { ...settings.developer, showContextChangeNotice: settings.developer?.showContextChangeNotice === false } })} />}
          />
        </SettingsSection>
      </SettingsPanel>
    </div>
  );
}
