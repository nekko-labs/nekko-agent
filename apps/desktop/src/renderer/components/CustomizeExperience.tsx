import React, { lazy, Suspense, useEffect, useState } from 'react';
import { useStore } from '../store.js';
import { saveSettings, openSettingsGroup } from '../settingsIndex.js';
import { Modal } from './primitives/Modal.js';
import { WorkingStepsExample } from './WorkingStepsExample.js';
import { ToneChoice } from './ToneChoice.js';
import { ThemePresetPicker } from './ThemePresetPicker.js';
import { WhatShowsSettings } from './WhatShowsSettings.js';
import { ChevronDownIcon, CloseIcon } from '../icons.js';
import { useT } from '../i18n.js';
import './customizeExperience.css';
import { msg, tx, useTexts } from '../texts.js';

const Connectors = lazy(() => import('../views/ConnectorsView.js').then(m => ({ default: m.ConnectorsSection })));
const Skills = lazy(() => import('../views/SkillsView.js').then(m => ({ default: m.SkillsSection })));
const OPEN = 'nekko:customize';
export function openCustomize() { window.dispatchEvent(new Event(OPEN)); }

/** One destination; catalog tabs reuse their existing install and permission flows. */
export function CustomizeExperience() {
  useTexts();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('Experience');
  useEffect(() => {
    const show = () => { setTab('Experience'); setOpen(true); };
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, []);
  if (!open) return null;
  const settings = (group: string) => { setOpen(false); openSettingsGroup(group); };
  return <Modal title={tx('Customize')} onClose={() => setOpen(false)} className="customize-experience">
    <header className="flex items-center justify-between px-6 pt-5">
      <h1 className="text-xl font-semibold">{tx('Customize')}</h1>
      <button className="btn btn-ghost" aria-label={tx('Close Customize')} onClick={() => setOpen(false)}><CloseIcon className="h-4 w-4" /></button>
    </header>
    <div role="tablist" aria-label={tx('Customize your experience')} className="customize-tabs">
      {[msg('Experience'), msg('Connectors'), msg('Skills')].map((name, index, names) => <button key={name} id={`customize-${name}`} role="tab" aria-selected={tab === name} aria-controls="customize-panel" tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)} onKeyDown={e => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? names.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : names.length - 1)) % names.length;
        setTab(names[next]); document.getElementById(`customize-${names[next]}`)?.focus();
      }}>{tx(name)}</button>)}
    </div>
    <div id="customize-panel" role="tabpanel" aria-labelledby={`customize-${tab}`} className="customize-panel">
      <Suspense fallback={<p className="p-6" role="status">{tx('Loading…')}</p>}>
        {tab === 'Experience' && <ExperienceControls onSettings={settings} />}
        {tab === 'Connectors' && <div className="customize-content"><Connectors onAccounts={() => settings('connectors')} /></div>}
        {tab === 'Skills' && <div className="customize-content"><Skills /></div>}
      </Suspense>
    </div>
  </Modal>;
}

export function ExperienceControls({ onSettings }: { onSettings: (group: string) => void }) {
  useTexts();
  const tr = useT();
  const settings = useStore(s => s.settings);
  if (!settings) return <p role="status">{tx('Loading preferences…')}</p>;
  return <div className="customize-content customize-page">
    <section className="customize-theme">
      <h3>{tr('settings.theme')}</h3>
      <ThemePresetPicker settings={settings} update={patch => void saveSettings(patch)} showLabel={false} large
        beside={<button type="button" className="customize-link text-sm" onClick={() => onSettings('accessibility')}>{tx('Text size and accessibility →')}</button>} />
    </section>
    <section>
      <h3>{tx('Tone')}</h3>
      <p>{tx('How replies sound. What Nekko can do stays the same.')}</p>
      <ToneChoice />
    </section>
    <section>
      <h3>{tx('How agents work')}</h3>
      <div className="-mx-3 mt-(--q-inline)">
        <SettingsLink title={tx('Agent behavior')} detail={tx('When agents ask first and how they delegate')} onClick={() => onSettings('agents')} />
        <SettingsLink title={tx('Standing instructions')} detail={tx('What every agent should know')} onClick={() => onSettings('general')} />
      </div>
    </section>
    <section>
      <WhatShowsSettings />
    </section>
    <section>
      <h3>{tx('Working steps')}</h3>
      <p>{tx('What you see while a reply is being written. Finished steps fold to one line.')}</p>
      <WorkingStepsExample />
    </section>
  </div>;
}

/** A row that opens a page of Settings. */
function SettingsLink({ title, detail, onClick }: { title: string; detail: string; onClick: () => void }) {
  return <button type="button" className="quiet-row py-(--q-inline)" onClick={onClick}>
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-medium">{title}</span>
      <span className="mt-(--q-tight) block text-xs text-ink-faint">{detail}</span>
    </span>
    <ChevronDownIcon className="h-4 w-4 shrink-0 -rotate-90 text-ink-soft" aria-hidden />
  </button>;
}
