import { afterEach, describe, expect, it } from 'vitest';
import { setPluginThemePresets, themePresetFromPlugin, type ThemePreset } from '@nekko-agent/shared';
import { resolveThemeAppearance, themeModePatch, themePalettePatch } from './themeMode.js';

// What plugins:contributions lists for a Style plugin's theme (#4327).
const contribution = {
  kind: 'theme', id: 'com.example.calm:calm', part: 'calm',
  detail: { id: 'calm', label: 'Calm', mode: 'dark', accent: '#7fb3a8', accent2: '#c9a86a', swatch: ['#7fb3a8', '#c9a86a', '#10201c'], paper: '#0c1714', surface: '#132420' },
  from: { plugin: 'com.example.calm', name: 'Calm', version: '1.0.0', level: 'style', verified: false },
};
const calm = themePresetFromPlugin(contribution) as ThemePreset;

afterEach(() => setPluginThemePresets([]));

describe('themes from plugins', () => {
  it('a plugin theme becomes a preset that names its plugin', () => {
    expect(calm).toMatchObject({ id: 'com.example.calm:calm', mode: 'dark', label: 'Calm', paper: '#0c1714', surface: '#132420', plugin: { id: 'com.example.calm', name: 'Calm' } });
    expect(themePresetFromPlugin({ ...contribution, kind: 'skill' })).toBeUndefined();
    expect(themePresetFromPlugin({ ...contribution, detail: { ...contribution.detail, accent: 'red' } })).toBeUndefined();
    expect(themePresetFromPlugin({ ...contribution, detail: { ...contribution.detail, paper: 'url(x)' } })?.paper).toBeUndefined();
  });

  it('picking it applies it in its own mode, whatever mode was on', () => {
    setPluginThemePresets([calm]);
    const patch = themePalettePatch({ theme: 'light', themePreset: 'x-plum-white' }, calm.id, false);
    expect(patch).toEqual({ theme: 'dark', themePreset: calm.id, accent: '#7fb3a8', accent2: '#c9a86a' });
    const r = resolveThemeAppearance(patch, false);
    expect(r).toMatchObject({ mode: 'dark', presetId: calm.id, accent: '#7fb3a8', accent2: '#c9a86a' });
    expect(r.preset?.plugin?.id).toBe('com.example.calm');
  });

  it('turning the plugin off falls back to System and its colours', () => {
    setPluginThemePresets([calm]);
    const saved = themePalettePatch({}, calm.id, true);
    setPluginThemePresets([]);
    const r = resolveThemeAppearance(saved, true);
    expect(r.presetId).toBe('x-plum-dark');
    expect(r.accent).not.toBe('#7fb3a8');
    expect(r.preset?.plugin).toBeUndefined();
  });

  it('switching mode leaves the plugin theme for Nekko\'s own look', () => {
    setPluginThemePresets([calm]);
    const saved = themePalettePatch({}, calm.id, true);
    const patch = themeModePatch(saved, 'light', true);
    expect(patch.themePreset).toBe('system');
    expect(resolveThemeAppearance(patch, true)).toMatchObject({ mode: 'light', presetId: 'x-plum-white' });
  });
});
