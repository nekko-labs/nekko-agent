import React, { useRef, useState } from 'react';
import { findThemePreset, pluginThemePresets, SIMPLE_ITEMS, pieceOn, WORKING_STEPS, type AppSettings, type ThemePreset } from '@nekko-agent/shared';
import { ChatIcon, ChevronIcon, LayoutIcon, ListIcon, PanelLeftIcon, PencilIcon, RepeatIcon, SparkleIcon, WaveformIcon } from '../../icons.js';
import { loadWallState, saveWallState, toWallSetting } from '../../commandWall.js';
import { useAgentsView } from '../../agentsView.js';
import { useComposerStyle } from '../../composerPanel.js';
import { readTone } from '../../experienceTone.js';
import { PLAN_DISPLAYS, type PlanDisplay } from '../../planDisplay.js';
import { navOrder, railItemVisible } from '../../nav-order.js';
import { RAIL_KEYS } from '../../railItems.js';
import { useSimpleChoices, useWorkingSteps } from '../../simpleMode.js';
import { textScaleOf, useStore, viewEnabled, type View } from '../../store.js';
import { TEXT_SCALES } from '../../textScale.js';
import { msg, tx, useTexts } from '../../texts.js';
import { THEME_ICON, ThemeIcon } from '../../theme-icons.js';
import { themePaletteDefaults, themePalettePatch } from '../../themeMode.js';
import { FontsSection, fontName } from '../../views/StyleSection.js';
import { SidebarSettings } from '../../views/SidebarSettings.js';
import { Toggle } from '../../views/SettingsView.js';
import { WallLayoutSettings } from '../../views/WallLayoutSettings.js';
import { EditLayoutSection } from '../EditLayoutSection.js';
import { ErrorBoundary } from '../ErrorBoundary.js';
import { LayoutSection } from '../LayoutSection.js';
import { SlideToggle } from '../library/SlideToggle.js';
import { radioKeys } from '../primitives/radioKeys.js';
import { OpenNewAgentsSettings } from '../ScreensControl.js';
import { SettingsHub, SettingsHubHome, SettingsPanel } from '../SettingsPanel.js';
import { SettingRow, SettingsSection } from '../SettingsSection.js';
import { switchMode, themeInUse, themeName, ThemePreview } from '../ThemeGallery.js';
import { SEASONAL, THEMES } from '../ThemePresetPicker.js';
import { ToneChoice } from '../ToneChoice.js';
import { WhatShowsSettings } from '../WhatShowsSettings.js';
import { WorkingStepsExample } from '../WorkingStepsExample.js';
import { YourLookSection } from '../YourLookSection.js';
import { BannerCat } from './BannerCat.js';
import { LookPreview, type Look } from './LookPreview.js';
import { MessageBoxChoice, OpenChatsChoice } from './choices.js';
import { changeLook } from './lookChange.js';
import { MotionSection } from './MotionSection.js';
import './look.css';

type Update = (patch: Partial<AppSettings>) => unknown;
type Props = { settings: AppSettings; update: Update };

const prefersDark = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;

/** What is drawn now: the person's own density, else the theme's. */
export function densityOf(settings: AppSettings): Look['density'] {
  return settings.density ?? (themeInUse(settings).preset?.density === 'compact' ? 'compact' : 'comfortable');
}

/** The theme that is on, as its cat: one half lit, one in shade. Light and dark open from the switch. */
function ThemeCard({ settings, look }: { settings: AppSettings; look: Look }) {
  const { mode } = themeInUse(settings);
  const dark = mode === 'dark';
  const at = useRef<HTMLDivElement>(null);
  const pick = (next: 'light' | 'dark') => {
    if ((next === 'dark') === dark) return;
    const { patch, note } = switchMode(settings, next === 'dark');
    void changeLook(patch, at.current);
    if (note) useStore.getState().pushToast('info', note);
  };
  return (
    <section id="appearance" className="member-card theme-card" aria-label={tx('Theme')} data-theme-line>
      <BannerCat className="member-cat" half eyes={dark ? 'happy' : 'open'} />
      <div className="member-plan">{tx('Theme')}</div>
      <p className="member-name">{themeName(settings)}</p>
      <div className="member-line">{[look.density === 'compact' ? tx('Compact|density') : tx('Comfortable'), look.view === 'tabs' ? tx('Tabs') : tx('Board'), tx('Text at {n}%', { n: look.scale })].join(' · ')}</div>
      <div className="member-foot">
        <div ref={at}>
          <SlideToggle className="look-mode" label={tx('Light or dark')} value={dark ? 'dark' : 'light'} onChange={pick} options={[{ id: 'light', label: tx('Light') }, { id: 'dark', label: tx('Dark') }]} />
        </div>
      </div>
    </section>
  );
}

/** Every theme that is here, in one line. */
function ThemeStrip({ settings }: { settings: AppSettings }) {
  // Read again when the engine's plugin themes change (#4327).
  useStore((s) => s.pluginThemes);
  const { mode, presetId } = themeInUse(settings);
  const own = [...THEMES, ...SEASONAL].map((t) => {
    const colors = themePaletteDefaults(findThemePreset(t.id)!, mode);
    return { id: t.id, name: t.label, on: colors.id === presetId, accent: colors.accent, preset: undefined as ThemePreset | undefined };
  });
  const plugins = pluginThemePresets().map((p) => ({ id: p.id, name: p.label, on: p.id === presetId, accent: p.accent, preset: p as ThemePreset | undefined }));
  const all = [...own, ...plugins];
  const stop = Math.max(0, all.findIndex((t) => t.on));
  return (
    <div className="theme-strip" role="radiogroup" aria-label={tx('Themes')}>
      {all.map((t, i) => (
        <button key={t.id} type="button" role="radio" aria-checked={t.on} tabIndex={i === stop ? 0 : -1} className="theme-swatch-button" onKeyDown={radioKeys} data-theme-tile={t.id}
          onClick={() => { if (!t.on) void changeLook(themePalettePatch(settings, t.id, prefersDark())); }}>
          <span className="theme-strip-art" style={{ color: t.accent }}>{t.preset ? <ThemePreview preset={t.preset} accent={t.accent} /> : <ThemeIcon name={THEME_ICON[t.id]} />}</span>
          <span className="max-w-full truncate">{t.name}</span>
        </button>
      ))}
    </div>
  );
}

function TextSize({ settings, update }: Props) {
  const now = textScaleOf(settings.textScale);
  return (
    <SettingsSection id="style-text-size" title={tx('Text size')}>
      <div className="text-sizes" role="radiogroup" aria-label={tx('Text size')}>
        {TEXT_SCALES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={s === now} tabIndex={s === now ? 0 : -1} onKeyDown={radioKeys} onClick={() => void update({ textScale: s })}>
            <span aria-hidden="true" style={{ fontSize: `${0.18 * s}px` }}>Aa</span><small>{s}%</small>
          </button>
        ))}
      </div>
    </SettingsSection>
  );
}

const PLAN_WORDS: Record<PlanDisplay, string> = { full: msg('Full plan'), balanced: msg('Timeline and step'), one: msg('Timeline'), hidden: msg('Hidden') };

/** Look and layout: the theme, one drawing of the app that follows each choice, and a page for everything else. */
export function LookPage({ settings, update, wavePreset }: Props & { wavePreset: string | undefined }) {
  useTexts();
  const view = useAgentsView();
  const box = useComposerStyle();
  const [steps] = useWorkingSteps();
  const [choices] = useSimpleChoices();
  const density = densityOf(settings);
  // Shown at once; the saved one again when the save ends, so a failed one goes back.
  const [picked, setPicked] = useState<Look['density'] | null>(null);
  const pieces = SIMPLE_ITEMS.filter((i) => i.platforms.includes('desktop') && !i.fixed);
  const railCount = navOrder(RAIL_KEYS, settings.navOrder).filter((k) => k !== 'command' && k !== 'settings' && viewEnabled(k as View, settings) && railItemVisible(k, settings.sidebarViews)).length;
  const look: Look = { density: picked ?? density, view, box, scale: textScaleOf(settings.textScale) };
  return (
    <SettingsHub name={tx('Look and layout')}>
      <SettingsHubHome className="look-home">
        <ErrorBoundary label="Theme"><ThemeCard settings={settings} look={look} /></ErrorBoundary>
        <ThemeStrip settings={settings} />
        <ErrorBoundary label="Preview"><LookPreview settings={settings} look={look} /></ErrorBoundary>
        <div>
          <SettingRow title={tx('Density')} control={<SlideToggle label={tx('Density')} value={look.density} options={[{ id: 'comfortable', label: tx('Comfortable') }, { id: 'compact', label: tx('Compact|density') }]}
            onChange={async (d) => { setPicked(d); await update({ density: d }); setPicked((now) => (now === d ? null : now)); }} />} />
          <OpenChatsChoice />
          <MessageBoxChoice />
        </div>
        <TextSize settings={settings} update={update} />
        <h3 className="settings-more">{tx('More')}</h3>
      </SettingsHubHome>

      <SettingsPanel id="fonts" title={tx('Fonts')} Icon={PencilIcon} line={fontName(settings)}>
        <div id="settings-style"><ErrorBoundary label="Style"><FontsSection settings={settings} update={update} /></ErrorBoundary></div>
      </SettingsPanel>
      <SettingsPanel id="in-chat" title={tx('What shows in a chat')} Icon={ChatIcon} line={tx('{on} of {total} on', { on: pieces.filter((i) => pieceOn(i.id, choices)).length, total: pieces.length })}>
        <ErrorBoundary label="What shows"><WhatShowsSettings /></ErrorBoundary>
        <SettingsSection id="plan-display" title={tx('Plan above the message box')}>
          <SlideToggle className="mt-(--q-inline)" label={tx('Plan display')} value={settings.planDisplay ?? 'balanced'} onChange={(planDisplay) => void update({ planDisplay })} options={PLAN_DISPLAYS.map(({ value }) => ({ id: value, label: tx(PLAN_WORDS[value]) }))} />
        </SettingsSection>
      </SettingsPanel>
      <SettingsPanel id="steps" title={tx('Working steps')} Icon={ListIcon} line={tx(WORKING_STEPS.find((s) => s.id === steps)!.label)}>
        <SettingsSection id="working-steps" title={tx('Working steps')} help={tx('The tools and reasoning behind each reply. The status line under the conversation always says what is happening now.')}>
          <WorkingStepsExample />
        </SettingsSection>
      </SettingsPanel>
      <SettingsPanel id="places" title={tx('Sidebar and places')} Icon={PanelLeftIcon} line={tx('{n} shown', { n: railCount })}>
        <ErrorBoundary label="Sidebar"><SidebarSettings settings={settings} update={update} /></ErrorBoundary>
        <ErrorBoundary label="Edit layout"><EditLayoutSection /></ErrorBoundary>
      </SettingsPanel>
      <SettingsPanel id="agents-page" title={tx('Agents page')} Icon={LayoutIcon}>
        <SettingsSection bare id="agents-wall" title={tx('Agents wall')}>
          <SettingRow
            title={tx('Auto-add new agents')}
            detail={tx('Add newly created top-level agents to the wall automatically.')}
            control={<Toggle aria-label={tx('Auto-add new agents')} on={loadWallState(localStorage, settings.commandWall).autoAdd} onChange={async (v) => {
              const wall = { ...loadWallState(localStorage, settings.commandWall), autoAdd: v };
              await update({ commandWall: toWallSetting(wall) });
              saveWallState(localStorage, wall);
            }} />}
          />
          <WallLayoutSettings settings={settings} update={update} />
        </SettingsSection>
        <ErrorBoundary label="Open new agents"><OpenNewAgentsSettings /></ErrorBoundary>
        <ErrorBoundary label="Layout"><LayoutSection /></ErrorBoundary>
      </SettingsPanel>
      <SettingsPanel id="motion" title={tx('Motion and fun')} Icon={SparkleIcon} line={settings.reduceMotion === 'always' ? tx('Reduced') : tx('Match system')}>
        <MotionSection settings={settings} update={update} wavePreset={wavePreset} />
      </SettingsPanel>
      <SettingsPanel id="tone" title={tx('Tone')} Icon={WaveformIcon} line={tx(readTone(settings.systemInstructions ?? ''))}>
        <ToneChoice />
      </SettingsPanel>
      <SettingsHubHome>
        <button type="button" className="settings-go" onClick={() => useStore.getState().openPlugins('themes')} data-theme-change><span className="font-medium">{tx('Get more themes')}</span><ChevronIcon className="settings-fold-chevron ml-auto" /></button>
      </SettingsHubHome>
      <SettingsPanel id="look" title={tx('Your look')} Icon={RepeatIcon}>
        <ErrorBoundary label="Your look"><YourLookSection /></ErrorBoundary>
      </SettingsPanel>
    </SettingsHub>
  );
}
