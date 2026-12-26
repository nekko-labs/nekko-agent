import React, { lazy, Suspense, useEffect, useState } from 'react';
import { useStore } from '../store.js';
import { saveSettings, openSettingsGroup } from '../settingsIndex.js';
import { Modal } from './primitives/Modal.js';
import { WorkingStepsChoice } from './WorkingStepsSetting.js';
import { ThemePresetPicker } from './ThemePresetPicker.js';
import { WhatShowsSettings } from './WhatShowsSettings.js';
import { CloseIcon } from '../icons.js';
import { readTone, withTone, TONES } from '../experienceTone.js';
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
  const settings = useStore(s => s.settings);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  if (!settings) return <p role="status">{tx('Loading preferences…')}</p>;
  const tone = readTone(settings.systemInstructions ?? '');
  return <div className="customize-content">
    <h2 className="text-2xl font-medium">{tx('Make Nekko work your way')}</h2>
    <p className="mt-2 text-sm text-ink-soft">{tx('Choose what you see and how your agents work. The same capabilities, with the details you want.')}</p>
    <section className="customize-section">
      <h3>{tx('Working steps')}</h3>
      <p>{tx('Smart shows the steps when the agent works on a project and folds them in conversations.')}</p>
      <WorkingStepsChoice />
    </section>
    <section className="customize-section">
      <h3>{tx('Tone')}</h3>
      <p>{tx('A communication preference, sent with your existing standing instructions. Safety rules and permissions stay the same.')}</p>
      <select aria-label={tx('Agent tone')} className="input mt-3" value={tone} disabled={saving} onChange={async e => {
        const nextTone = e.target.value as keyof typeof TONES;
        setSaving(true); setError('');
        try { await saveSettings({ systemInstructions: withTone(settings.systemInstructions ?? '', nextTone) }); }
        catch (e) { setError(e instanceof Error ? e.message : tx('Could not save tone. Try again.')); }
        finally { setSaving(false); }
      }}>{Object.keys(TONES).map(name => <option key={name} value={name}>{tx(name)}</option>)}</select>
      {error && <p role="alert" className="text-danger">{error}</p>}
    </section>
    <section className="customize-section">
      <h3>{tx('Visual experience')}</h3>
      <ThemePresetPicker settings={settings} update={async patch => { await saveSettings(patch); useStore.getState().applyTheme(); }} showLabel={false} />
      <button className="btn btn-ghost mt-3" onClick={() => onSettings('accessibility')}>{tx('Text size and accessibility →')}</button>
    </section>
    <section className="customize-section">
      <h3>{tx('How agents work')}</h3>
      <p>{tx('Choose when agents ask first, how they delegate, and your standing instructions. Permission changes use the existing confirmation flow.')}</p>
      <button className="btn btn-outline mt-3" onClick={() => onSettings('agents')}>{tx('Agent behavior →')}</button>
      <button className="btn btn-ghost mt-3" onClick={() => onSettings('general')}>{tx('Standing instructions →')}</button>
    </section>
    <section className="customize-section">
      <WhatShowsSettings />
    </section>
  </div>;
}
