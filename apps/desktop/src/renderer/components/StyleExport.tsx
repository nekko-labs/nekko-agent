import React, { useState } from 'react';
import { findThemePreset, styleTheme, type InstalledPlugin, type StyleTheme, type StyleToken } from '@nekko-agent/shared';
import { Modal } from './primitives/Modal.js';
import { useStore } from '../store.js';
import { resolveThemeAppearance, themePalettePatch } from '../themeMode.js';
import { saveSettings } from '../settingsIndex.js';

/*
 * Your look as a Style plugin (#4335): what shows and the theme, written by the
 * engine as a .nekko package with nothing in it that runs. Installing it on
 * another computer is installing a plugin; installing your own export also
 * picks its theme.
 */

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const TOKEN_VARS: Record<StyleToken, string> = {
  paper: '--paper', surface: '--surface', surface2: '--surface-2', ink: '--ink', inkSoft: '--ink-soft', inkFaint: '--ink-faint', line: '--line',
};

/** The theme on screen now, colours read from the page so a built-in preset's surfaces come too. */
export function currentStyleTheme(): StyleTheme | null {
  const settings = useStore.getState().settings;
  const prefersDark = !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const look = resolveThemeAppearance(settings, prefersDark);
  const css = getComputedStyle(document.documentElement);
  const tokens: Partial<Record<StyleToken, string>> = {};
  for (const [k, v] of Object.entries(TOKEN_VARS) as [StyleToken, string][]) tokens[k] = css.getPropertyValue(v).trim();
  return styleTheme({ mode: look.mode, accent: look.accent, accent2: look.accent2, preset: look.preset, tokens });
}

/** Saves bytes as a file through the download the app's window turns into a save dialog. */
export function download(name: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Whether a plugin is one of this person's own exports: `local.` ids come only from Export. */
export const isOwnExport = (p: Pick<InstalledPlugin, 'id' | 'level'>) => p.level === 'style' && p.id.startsWith('local.');

/** After installing an export, its theme becomes the one in use, as on the computer it came from. */
export async function applyExportedTheme(p: InstalledPlugin): Promise<boolean> {
  if (!isOwnExport(p)) return false;
  await useStore.getState().loadPluginThemes?.();
  const id = `${p.id}:theme`;
  if (!findThemePreset(id)) return false;
  const settings = useStore.getState().settings ?? {};
  const prefersDark = !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  await saveSettings(themePalettePatch(settings, id, prefersDark));
  return true;
}

export function StyleExportSheet({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('My setup');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      const out = await window.nekko.exportStylePlugin({ name: name.trim(), theme: currentStyleTheme() });
      download(out.fileName, out.data);
      useStore.getState().pushToast('success', `Exported ${out.fileName}.`);
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally { setBusy(false); }
  };
  return (
    <Modal title="Export your look" labelledBy="style-export-title" onClose={() => { if (!busy) onClose(); }} zIndex={100} overlayClassName="p-4" className="w-full max-w-[440px] rounded-2xl bg-surface p-5 shadow-(--shadow-float)">
      <div data-style-export>
        <h2 id="style-export-title" className="text-base font-semibold">Export your look</h2>
        <p className="mt-(--q-tight) text-sm text-ink-soft">
          Saves what shows and your theme as a Style plugin. Install it on another computer, or share it: it has nothing in it that runs.
        </p>
        <label className="mt-(--q-group) block text-sm font-medium" htmlFor="style-export-name">Name</label>
        <input
          id="style-export-name"
          className="input mt-1 w-full"
          value={name}
          maxLength={60}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) void run(); }}
          data-style-export-name
        />
        <p className="mt-(--q-inline) text-xs text-ink-faint">Fonts, text size and the order of the side bar stay on this computer.</p>
        {error && <p className="mt-(--q-inline) text-xs text-danger-text" role="alert">{error}</p>}
        <div className="mt-(--q-group) flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy || !name.trim()} onClick={() => void run()} data-style-export-go>Export</button>
        </div>
      </div>
    </Modal>
  );
}
