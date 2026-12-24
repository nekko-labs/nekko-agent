import React from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { useT } from '../i18n.js';
import { Toggle } from './SettingsView.js';
import { SettingRow, SettingsSection } from '../components/SettingsSection.js';
import { tx, useTexts } from '../texts.js';

type Props = { settings: AppSettings; update: (patch: Partial<AppSettings>) => void };

export function DesktopBehaviorSection({ settings, update }: Props) {
  useTexts();
  return <SettingsSection id="desktop-behavior" title={tx('Desktop behavior')}>
    <SettingRow className="mt-(--q-inline)" title={tx('When I close the window')} htmlFor="desktop-close-behavior"
      detail={tx('Keep agents working in the system tray, or shut down Nekko and its managed processes. Sleep and shutdown can interrupt background work.')}
      control={<select id="desktop-close-behavior" className="quiet-field max-w-[200px] py-1.5" value={settings.desktopCloseBehavior ?? 'tray'} onChange={e => update({ desktopCloseBehavior: e.target.value === 'shutdown' ? 'shutdown' : 'tray' })}>
        <option value="tray">{tx('Keep running in tray')}</option><option value="shutdown">{tx('Shut down Nekko')}</option>
      </select>} />
    <LowMemoryRows settings={settings} update={update} />
  </SettingsSection>;
}

/** The tray's low-memory prompt: the remembered choice, and the apps always closed. */
function LowMemoryRows({ settings, update }: Props) {
  const apps = settings.lowMemoryCloseApps ?? [];
  return <>
    <SettingRow title={tx('When memory runs low')} htmlFor="desktop-low-memory"
      detail={tx("Nekko asks above the tray whether to close the app holding the most memory, shut down Nekko's local models (agents using them stop), or ignore it. A remembered choice is used without asking.")}
      control={<select id="desktop-low-memory" className="quiet-field max-w-[200px] py-1.5" value={settings.lowMemoryAction ?? 'ask'} onChange={e => update({ lowMemoryAction: e.target.value === 'release' || e.target.value === 'ignore' ? e.target.value : undefined })}>
        <option value="ask">{tx('Ask me')}</option><option value="release">{tx('Shut down local models')}</option><option value="ignore">{tx('Do nothing')}</option>
      </select>} />
    {apps.length > 0 && <div className="mt-(--q-group)" aria-labelledby="desktop-low-memory-apps">
      <div id="desktop-low-memory-apps" className="quiet-group-label">{tx('Always ask these apps to close')}</div>
      <p className="mt-(--q-tight) text-xs text-ink-faint">{tx('When one of them holds the most memory, Nekko asks it to close the way its close button would, so it can still ask to save.')}</p>
      <ul className="-mx-2 mt-(--q-inline)">
        {apps.map(app => <li key={app} className="quiet-row min-h-(--q-row) gap-2 px-2!" data-quiet-row>
          <span className="min-w-0 flex-1 truncate text-sm">{app}</span>
          <button type="button" className="btn btn-ghost quiet-row-action py-1 text-xs" aria-label={tx('Stop closing {app}', { app })} onClick={() => update({ lowMemoryCloseApps: apps.filter(a => a !== app) })}>{tx('Stop closing')}</button></li>)}
      </ul>
    </div>}
  </>;
}

export function AnimationsSection({ settings, update }: Props) {
  return <SettingsSection id="animations" title={tx('Animations')}>
    <SettingRow className="mt-(--q-inline)" title={tx('Agent activity animation')}
      detail={tx("Nekko moves beside Agent panel groups while agents work. Off holds Nekko still. This setting decides, whatever your system's reduce motion preference says.")}
      control={<Toggle aria-label={tx('Agent activity animation')} on={settings.agentActivityAnimation !== false} onChange={v => update({ agentActivityAnimation: v })} />} />
  </SettingsSection>;
}

/**
 * Settings > Look and layout > Accessibility. Reduce motion can add to the
 * OS preference (Always) but never undo it, so there is no "Never".
 */
export function AccessibilitySection({ settings, update }: Props) {
  // The OS preference on its own, to say why "Match system" is already still.
  const osReduced = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const choice = settings.reduceMotion === 'always' ? 'always' : 'system';
  return <SettingsSection id="accessibility" title={tx('Accessibility')}>
    <SettingRow className="mt-(--q-inline)" title={tx('Reduce motion')} htmlFor="accessibility-reduce-motion"
      detail={choice === 'system'
        ? osReduced ? tx('Your system asks for less motion, so Nekko keeps still: no animated reply text, fades or moving backgrounds.') : tx('Follows your system. Always stops animated reply text, fades, moving backgrounds and other decorative movement in Nekko only.')
        : tx('Nekko keeps still: no animated reply text, fades or moving backgrounds. Text and changes still appear straight away.')}
      control={<select id="accessibility-reduce-motion" className="quiet-field max-w-[200px] py-1.5" value={choice} onChange={e => update({ reduceMotion: e.target.value === 'always' ? 'always' : 'system' })}>
        <option value="system">{tx('Match system')}</option><option value="always">{tx('Always')}</option>
      </select>} />
  </SettingsSection>;
}

export function FunSection({ settings, update }: Props) {
  const tr = useT();
  return <SettingsSection id="fun" title={tx('Fun')} help={tx('A little more Nekko. All optional.')}>
    <SettingRow className="mt-(--q-inline)" title={tr('settings.mascot')}
      control={<Toggle aria-label={tx('Show Nekko mascot')} on={settings.mascotEnabled} onChange={v => update({ mascotEnabled: v })} />} />
    <SettingRow title={tx('Tray farewell')}
      detail={tx('Nekko blinks and says goodbye above the tray for two seconds when the desktop window hides. The first-close explanation is always shown.')}
      control={<Toggle aria-label={tx('Tray farewell')} on={settings.trayFarewellEnabled !== false} onChange={v => update({ trayFarewellEnabled: v })} />} />
  </SettingsSection>;
}
