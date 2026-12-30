import React from 'react';
import { findThemePreset, isPluginThemeId, pluginThemePresets, themePresetOf, type AppSettings, type CatalogPlugin, type ThemePreset } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { msg, tx } from '../texts.js';
import { resolveThemeAppearance, themeModePatch, themePaletteDefaults, themePalettePatch } from '../themeMode.js';
import { useT } from '../i18n.js';
import { THEME_ICON, ThemeIcon } from '../theme-icons.js';
import { WHEEL_SWATCH, CustomColors, SEASONAL, ThemeModeSwitch, THEMES } from './ThemePresetPicker.js';
import './ThemeGallery.css';

/*
 * Plugins › Themes is where a theme is chosen (#5470, design
 * nekko-designs/theme-picker-in-plugins-design.html, option A): Nekko's own
 * themes, the ones from plugins, and the catalog's, on one page. Settings ›
 * Look and layout keeps one line that names the theme and opens this page.
 */

type Update = (patch: Partial<AppSettings>) => void;

const prefersDark = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
/** The theme in use. Settings from before Nekko's theme had its own id say only light or dark: that is Nekko's. */
function themeInUse(settings: AppSettings) {
  const now = resolveThemeAppearance(settings, prefersDark());
  const plain = !now.presetId || now.presetId === 'light' || now.presetId === 'dark';
  return { ...now, presetId: plain ? (now.mode === 'dark' ? 'x-plum-dark' : 'x-plum-white') : now.presetId };
}

const SURFACES = { paper: '--paper', surface: '--surface', surface2: '--surface-2', ink: '--ink', line: '--line' } as const;

/** A small window in the theme's own colours: Nekko's come from its styles, a plugin's from the plugin. */
export function ThemePreview({ preset, accent }: { preset: ThemePreset; accent: string }) {
  const own = Object.fromEntries(Object.entries(SURFACES).flatMap(([key, name]) => {
    const value = preset[key as keyof typeof SURFACES];
    return preset.plugin && value ? [[name, value]] : [];
  }));
  return (
    <span className="theme-preview" data-theme={preset.mode} data-preset={preset.plugin ? undefined : preset.id} style={{ ...own, '--accent': accent } as React.CSSProperties} aria-hidden="true">
      <span className="theme-preview__rail" />
      <span className="theme-preview__page"><i /><i /><b /></span>
    </span>
  );
}

interface Entry { id: string; name: string; preset?: ThemePreset; accent: string; from?: string }

function ThemeGroup({ title, action, entries, activeId, onPick }: { title: string; action?: React.ReactNode; entries: Entry[]; activeId: string | undefined; onPick: (id: string) => void }) {
  if (!entries.length) return null;
  const icons = !entries[0].preset?.plugin;
  const at = entries.findIndex((e) => (e.preset?.id ?? e.id) === activeId);
  return (
    <section className="mt-(--q-section)">
      <div className="mb-3 flex items-baseline gap-3"><h3 className="text-sm font-semibold text-ink">{title}</h3>{action}</div>
      <div
        className={icons ? 'theme-gallery-icons' : 'theme-gallery'}
        role="radiogroup"
        aria-label={title}
        onKeyDown={(e) => {
          const step = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 0;
          if (!step && e.key !== 'Home' && e.key !== 'End') return;
          e.preventDefault();
          const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
          const now = all.indexOf(document.activeElement as HTMLButtonElement);
          const next = all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (now + step + all.length) % all.length];
          next?.focus();
          next?.click();
        }}
      >
        {entries.map((e, i) => (
          <button key={e.id} type="button" role="radio" aria-checked={i === at} tabIndex={i === (at < 0 ? 0 : at) ? 0 : -1} className={icons ? 'theme-swatch-button' : 'theme-tile'} onClick={() => onPick(e.id)} data-theme-tile={e.id}>
            {e.preset?.plugin ? <ThemePreview preset={e.preset} accent={e.accent} /> : (
              <span className="theme-swatch" style={{ color: e.accent }}>
                {e.preset ? <ThemeIcon name={THEME_ICON[e.id]} /> : (
                  <span aria-hidden className="h-8 w-8 rounded-full border border-line" style={{ background: WHEEL_SWATCH }} />
                )}
              </span>
            )}
            <span className={icons ? 'text-sm font-medium' : 'mt-2.5 block truncate text-sm font-medium'}>{e.name}</span>
            {e.from && <span className="block truncate text-xs text-ink-faint">{tx('From {plugin}', { plugin: e.from })}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}

/** What switching to light or dark does, and the words when the plugin's theme has no such version. */
export function switchMode(settings: AppSettings, dark: boolean): { patch: Partial<AppSettings>; note?: string } {
  const patch = themeModePatch(settings, dark ? 'dark' : 'light', prefersDark());
  const before = findThemePreset(themePresetOf(settings));
  if (!before?.plugin || isPluginThemeId(patch.themePreset)) return { patch };
  return { patch, note: dark ? tx('{theme} has no dark version, so Nekko is on.', { theme: before.label }) : tx('{theme} has no light version, so Nekko is on.', { theme: before.label }) };
}

/** The light and dark switch beside the page's heading. */
export function ThemeModeControl({ settings, update }: { settings: AppSettings; update: Update }) {
  const { mode } = resolveThemeAppearance(settings, prefersDark());
  return <ThemeModeSwitch dark={mode === 'dark'} onChange={(dark) => {
    const { patch, note } = switchMode(settings, dark);
    update(patch);
    if (note) useStore.getState().pushToast('info', note);
  }} />;
}

/** `more` draws the catalog's themes that are not installed; `onManage` opens the installed plugins. */
export function ThemeGallery({ settings, update, catalog, more, onManage }: { settings: AppSettings; update: Update; catalog: CatalogPlugin[]; more: (c: CatalogPlugin) => React.ReactNode; onManage: () => void }) {
  // Read again when the engine's plugin themes change (#4327).
  useStore((s) => s.pluginThemes);
  const tr = useT();
  const { mode, presetId, preset, accent, accent2 } = themeInUse(settings);
  const defaults = preset && themePaletteDefaults(preset, mode);
  const [editingBase, setEditingBase] = React.useState<string>();
  // Opening the editor does not write a fake preset or discard the base theme.
  const custom = editingBase === presetId || (defaults && (accent !== defaults.accent || accent2 !== defaults.accent2));
  const activeId = custom ? 'custom' : presetId;
  const own = (list: ReadonlyArray<{ id: string; label: string }>): Entry[] => list.map((t) => {
    const colors = themePaletteDefaults(findThemePreset(t.id)!, mode);
    const preset = findThemePreset(colors.id) ?? findThemePreset(t.id)!;
    return { id: t.id, name: t.label, preset: { ...preset, id: colors.id ?? preset.id, mode }, accent: colors.accent };
  });
  const plugins: Entry[] = pluginThemePresets().map((p) => ({ id: p.id, name: p.label, preset: p, accent: p.accent, from: p.plugin?.name }));
  const builtins = [...own(THEMES), { id: 'custom', name: tr('settings.customColors'), accent }];
  const pick = (id: string) => {
    if (id === 'custom') return setEditingBase(presetId);
    setEditingBase(undefined);
    update(themePalettePatch(settings, id, prefersDark()));
  };
  return (
    <div data-theme-gallery>
      <ThemeGroup title={tx('From Nekko')} entries={builtins} activeId={activeId} onPick={pick} />
      {custom && <CustomColors settings={settings} update={update} inline />}
      <ThemeGroup title={tx('Seasonal')} entries={own(SEASONAL)} activeId={activeId} onPick={pick} />
      <ThemeGroup title={tx('From your plugins')} entries={plugins} activeId={activeId} onPick={pick}
        action={<button type="button" className="text-xs text-ink-soft underline underline-offset-2 hover:text-ink" onClick={onManage} data-theme-manage>{tx('Manage')}</button>} />
      {catalog.length > 0 && (
        <section className="mt-(--q-section)" data-theme-more>
          <div className="mb-3 flex items-baseline gap-2"><h3 className="text-sm font-semibold text-ink">{tx('Get more')}</h3><span className="text-xs text-ink-faint">{tx('From the catalog. Installing one puts it on.')}</span></div>
          <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))' }}>{catalog.map(more)}</div>
        </section>
      )}
    </div>
  );
}

const MODE_WORDS = { light: msg('{theme}, light'), dark: msg('{theme}, dark') };

/** The theme that is on, in words. */
export function themeName(settings: AppSettings): string {
  const { mode, presetId } = themeInUse(settings);
  const preset = findThemePreset(presetId) ?? findThemePreset(mode)!;
  const known = [...THEMES, ...SEASONAL].find((t) => themePaletteDefaults(findThemePreset(t.id)!, mode).id === presetId);
  return preset.plugin ? preset.label : tx(MODE_WORDS[mode], { theme: known?.label ?? preset.label });
}

/** Settings › Look and layout › Theme and text: the theme that is on, and the way to the page where it is chosen. */
export function ThemeLine({ settings }: { settings: AppSettings }) {
  useStore((s) => s.pluginThemes);
  const { mode, presetId, accent } = themeInUse(settings);
  const preset = findThemePreset(presetId) ?? findThemePreset(mode)!;
  return (
    <div id="appearance" className="my-(--q-inline) flex min-w-0 items-center gap-4" data-theme-line>
      <span className="w-20 shrink-0"><ThemePreview preset={{ ...preset, mode }} accent={accent} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{themeName(settings)}</span>
        <span className="mt-(--q-tight) block text-xs text-ink-faint">{tx('Light and dark, colours and themes from plugins are in Plugins › Themes.')}</span>
      </span>
      <button type="button" className="btn shrink-0" onClick={() => useStore.getState().openPlugins('themes')} data-theme-change>{tx('Change theme')}</button>
    </div>
  );
}
