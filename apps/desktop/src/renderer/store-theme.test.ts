import * as splash from './splash.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { (globalThis as any).window = { innerWidth: 1280, addEventListener() {}, matchMedia: () => ({ matches: false }) }; });
const { useStore } = await import('./store.js');
const attrs = new Map<string, string>();
const props = new Map<string, string>();
const darkMode = (dark: boolean) => { window.matchMedia = vi.fn(() => ({ matches: dark }) as MediaQueryList); };
// What picking System in the theme picker saves.
const system = { theme: 'system', themePreset: 'system', accent: '#6d5efc', accent2: '#06b6d4' };
beforeEach(() => {
  attrs.clear();
  props.clear();
  (globalThis as any).document = { documentElement: {
    setAttribute: (key: string, value: string) => attrs.set(key, value), removeAttribute: (key: string) => attrs.delete(key),
    style: { setProperty: (key: string, value: string) => props.set(key, value), removeProperty: (key: string) => props.delete(key) },
  } };
  useStore.setState({ settings: null, settingsLoaded: false, resolvedPreset: undefined });
});

describe('System theme', () => {
  it('uses Dark Nekko when the computer is in dark mode', () => {
    darkMode(true);
    useStore.setState({ settings: system as any });
    useStore.getState().applyTheme();
    expect(attrs.get('data-theme')).toBe('dark');
    expect(attrs.get('data-preset')).toBe('x-plum-dark');
    expect(props.get('--accent')).toBe('#c084b5');
    expect(props.get('--accent-2')).toBe('#c99bb3');
    expect(useStore.getState().resolvedPreset).toBe('x-plum-dark');
  });
  it('uses Light Nekko when the computer is in light mode', () => {
    darkMode(false);
    useStore.setState({ settings: system as any });
    useStore.getState().applyTheme();
    expect(attrs.get('data-theme')).toBe('light');
    expect(attrs.get('data-preset')).toBe('x-plum-white');
    expect(props.get('--accent')).toBe('#5a2352');
    expect(props.get('--accent-2')).toBe('#8a4a7f');
    expect(useStore.getState().resolvedPreset).toBe('x-plum-white');
  });
  it('switches live when the computer changes mode', () => {
    useStore.setState({ settings: system as any });
    darkMode(true);
    useStore.getState().applyTheme();
    darkMode(false);
    useStore.getState().applyTheme();
    expect(attrs.get('data-preset')).toBe('x-plum-white');
    expect(props.get('--accent')).toBe('#5a2352');
  });
  it('keeps an accent the user chose on System', () => {
    darkMode(true);
    useStore.setState({ settings: { ...system, accent: '#ff0000' } as any });
    useStore.getState().applyTheme();
    expect(props.get('--accent')).toBe('#ff0000');
  });
  it.each([[true, 'dark', 'x-plum-dark', '#c084b5'], [false, 'light', 'x-plum-white', '#5a2352']])('treats a fresh profile with no saved theme as System (dark mode: %s)', (dark, mode, preset, accent) => {
    darkMode(dark);
    useStore.setState({ settings: {} as any });
    useStore.getState().applyTheme();
    expect(attrs.get('data-theme')).toBe(mode);
    expect(attrs.get('data-preset')).toBe(preset);
    expect(props.get('--accent')).toBe(accent);
    expect(useStore.getState().resolvedPreset).toBe(preset);
  });
  it.each([['light', true], ['dark', false], ['nebula', true]])('leaves the explicit %s preset as it was', (id, dark) => {
    darkMode(dark);
    useStore.setState({ settings: { theme: id === 'light' ? 'light' : 'dark', themePreset: id } as any });
    useStore.getState().applyTheme();
    expect(attrs.get('data-preset')).toBe(id);
    expect(attrs.get('data-theme')).toBe(id === 'light' ? 'light' : 'dark');
  });
});

describe('independent palette and mode application', () => {
  it.each(['nebula', 'terminal', 'nord', 'ember', 'autumn', 'winter'])('applies %s to the core light mode without a dark surface override', async (id) => {
    const { themePalettePatch } = await import('./themeMode.js');
    darkMode(true);
    const settings = themePalettePatch({ theme: 'light' }, id, true);
    useStore.setState({ settings: settings as any });
    useStore.getState().applyTheme();
    expect(attrs.get('data-theme')).toBe('light');
    expect(attrs.get('data-preset')).toBe(id);
    expect(props.get('--accent')).toBe(settings.accent);
    expect(props.get('--accent-2')).toBe(settings.accent2);
  });
});

describe('remembered splash palette', () => {
  it.each(['x-plum-dark', 'x-indigo-dark', 'nebula'])('passes the resolved %s palette after settings load', (id) => {
    const remember = vi.spyOn(splash, 'rememberSplashColours').mockImplementation(() => {});
    try {
      useStore.setState({ settings: { theme: 'dark', themePreset: id } as any, settingsLoaded: true });
      useStore.getState().applyTheme();
      expect(remember).toHaveBeenCalledWith(expect.any(Array), id);
    } finally { remember.mockRestore(); }
  });
  it.each(['dark', 'x-plum-dark', 'x-indigo-dark'])('preserves a custom accent on %s', (id) => {
    const remember = vi.spyOn(splash, 'rememberSplashColours').mockImplementation(() => {});
    try {
      useStore.setState({ settings: { theme: 'dark', themePreset: id, accent: '#336699' } as any, settingsLoaded: true });
      useStore.getState().applyTheme();
      expect(remember).toHaveBeenCalledWith(expect.arrayContaining(['#336699']), 'custom');
    } finally { remember.mockRestore(); }
  });
  it('does not overwrite cached colours before settings load', () => {
    const remember = vi.spyOn(splash, 'rememberSplashColours').mockImplementation(() => {});
    try {
      useStore.getState().applyTheme();
      expect(remember).not.toHaveBeenCalled();
    } finally { remember.mockRestore(); }
  });
});

describe('a plugin theme that sets its shape (#4956)', () => {
  const ide = { kind: 'theme', id: 'com.example.ide:ide', part: 'ide', from: { plugin: 'com.example.ide', name: 'IDE', version: '1.0.0', level: 'style', verified: false },
    detail: { id: 'ide', label: 'IDE', mode: 'dark', accent: '#4d9df8', accent2: '#61afef', font: 'geist-mono', corners: 'square', density: 'compact', panes: 'flat' } };
  const pick = { theme: 'dark', themePreset: 'com.example.ide:ide', accent: '#4d9df8', accent2: '#61afef' };
  const shape = () => ['font', 'corners', 'density', 'panes'].map((k) => attrs.get(`data-theme-${k}`));
  it('sets the shape only while it is chosen, and drops it when it is not', async () => {
    const shared = await import('@nekko-agent/shared');
    shared.setPluginThemePresets([shared.themePresetFromPlugin(ide)!]);
    useStore.setState({ settings: pick as any });
    useStore.getState().applyTheme();
    expect(shape()).toEqual(['geist-mono', 'square', 'compact', 'flat']);
    useStore.setState({ settings: system as any });
    useStore.getState().applyTheme();
    expect(shape()).toEqual([undefined, undefined, undefined, undefined]);
    shared.setPluginThemePresets([]);
  });
  it('follows the theme\'s density until the person picks one, and theirs wins on any theme', async () => {
    const shared = await import('@nekko-agent/shared');
    shared.setPluginThemePresets([shared.themePresetFromPlugin(ide)!]);
    useStore.setState({ settings: { ...pick, density: 'comfortable' } as any });
    useStore.getState().applyTheme();
    expect(attrs.get('data-theme-density')).toBe('comfortable');
    useStore.setState({ settings: { ...(system as any), density: 'compact' } });
    useStore.getState().applyTheme();
    expect(attrs.get('data-theme-density')).toBe('compact');
    useStore.setState({ settings: system as any });
    useStore.getState().applyTheme();
    expect(attrs.get('data-theme-density')).toBeUndefined();
    shared.setPluginThemePresets([]);
  });
  it('ignores values outside the fixed lists', async () => {
    const shared = await import('@nekko-agent/shared');
    const p = shared.themePresetFromPlugin({ ...ide, detail: { ...ide.detail, font: 'comic-sans', corners: 'url(x)', density: 'compact' } })!;
    expect(p.font).toBeUndefined();
    expect(p.corners).toBeUndefined();
    expect(p.density).toBe('compact');
  });
});

describe('a plugin theme that names an arrangement (#4960)', () => {
  const ide = { kind: 'theme', id: 'com.example.ide:ide', part: 'ide', from: { plugin: 'com.example.ide', name: 'IDE', version: '1.0.0', level: 'style', verified: false },
    detail: { id: 'ide', label: 'IDE', mode: 'dark', accent: '#4d9df8', accent2: '#61afef', arrangement: 'editor' } };
  const pick = { theme: 'dark', themePreset: 'com.example.ide:ide', accent: '#4d9df8', accent2: '#61afef' };
  it('turns it on while the theme is chosen, adds the status bar under the person\'s own choices, and never saves it', async () => {
    const shared = await import('@nekko-agent/shared');
    const { currentArrangement, setArrangement } = await import('./arrangement.js');
    const { pluginPieces } = await import('./pluginPieces.js');
    shared.setPluginThemePresets([shared.themePresetFromPlugin(ide)!]);
    useStore.setState({ settings: pick as any });
    useStore.getState().applyTheme();
    expect(currentArrangement()).toBe('editor');
    expect(pluginPieces().statusbar).toBe('show');
    // Another theme, or the plugin off: back to the person's own choices.
    useStore.setState({ settings: system as any });
    useStore.getState().applyTheme();
    expect(currentArrangement()).toBeUndefined();
    expect(pluginPieces().statusbar).toBeUndefined();
    shared.setPluginThemePresets([]);
    setArrangement(undefined);
  });
  it('drops a name Nekko does not ship', async () => {
    const shared = await import('@nekko-agent/shared');
    expect(shared.themePresetFromPlugin({ ...ide, detail: { ...ide.detail, arrangement: 'dock' } })!.arrangement).toBeUndefined();
    expect(shared.themePresetFromPlugin(ide)!.arrangement).toBe('editor');
  });
});

describe('the saved look paints before the plugin list arrives (#5015)', () => {
  const ide = { kind: 'theme', id: 'com.example.ide:ide', part: 'ide', from: { plugin: 'com.example.ide', name: 'IDE', version: '1.0.0', level: 'style', verified: false },
    detail: { id: 'ide', label: 'IDE', mode: 'dark', accent: '#4d9df8', accent2: '#61afef', paper: '#1e1f22', font: 'geist-mono', corners: 'square', density: 'compact', panes: 'flat' } };
  const pick = { theme: 'dark', themePreset: 'com.example.ide:ide', accent: '#4d9df8', accent2: '#61afef' };
  const KEY = 'nekko.themeSnapshot';
  let saved: Map<string, string>;
  beforeEach(() => {
    saved = new Map();
    (globalThis as any).localStorage = {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => { saved.set(k, v); },
      removeItem: (k: string) => { saved.delete(k); },
    };
    darkMode(true);
  });
  afterEach(async () => {
    delete (globalThis as any).localStorage;
    (await import('@nekko-agent/shared')).setPluginThemePresets([]);
    useStore.setState({ pluginThemesReady: false });
  });

  it('paints the saved plugin look with no settings and no plugin list yet', async () => {
    const shared = await import('@nekko-agent/shared');
    shared.setPluginThemePresets([shared.themePresetFromPlugin(ide)!]);
    useStore.setState({ settings: pick as any, pluginThemesReady: true });
    useStore.getState().applyTheme();
    expect(saved.get(KEY)).toContain('"presetId":"com.example.ide:ide"');

    // A new launch: nothing loaded yet.
    attrs.clear();
    props.clear();
    shared.setPluginThemePresets([]);
    useStore.setState({ settings: null, pluginThemesReady: false });
    useStore.getState().applyTheme();
    expect(attrs.get('data-preset')).toBe('com.example.ide:ide');
    expect(attrs.get('data-theme')).toBe('dark');
    expect(props.get('--paper')).toBe('#1e1f22');
    expect(props.get('--accent')).toBe('#4d9df8');
    expect(attrs.get('data-theme-font')).toBe('geist-mono');
    expect(attrs.get('data-theme-corners')).toBe('square');
  });

  it('keeps the saved look while the engine has not listed the plugin yet', async () => {
    const shared = await import('@nekko-agent/shared');
    shared.setPluginThemePresets([shared.themePresetFromPlugin(ide)!]);
    useStore.setState({ settings: pick as any, pluginThemesReady: true });
    useStore.getState().applyTheme();
    const before = saved.get(KEY);

    attrs.clear();
    props.clear();
    shared.setPluginThemePresets([]);
    useStore.setState({ settings: pick as any, pluginThemesReady: false });
    useStore.getState().applyTheme();
    expect(attrs.get('data-preset')).toBe('com.example.ide:ide');
    expect(props.get('--paper')).toBe('#1e1f22');
    // Nothing is overwritten while the plugin is unknown.
    expect(saved.get(KEY)).toBe(before);
  });

  it('a removed plugin falls back to the default and forgets its colours', async () => {
    const shared = await import('@nekko-agent/shared');
    shared.setPluginThemePresets([shared.themePresetFromPlugin(ide)!]);
    useStore.setState({ settings: pick as any, pluginThemesReady: true });
    useStore.getState().applyTheme();
    expect(saved.has(KEY)).toBe(true);

    attrs.clear();
    props.clear();
    shared.setPluginThemePresets([]);
    useStore.setState({ settings: pick as any, pluginThemesReady: true });
    useStore.getState().applyTheme();
    expect(attrs.get('data-preset')).toBe('x-plum-dark');
    expect(props.has('--paper')).toBe(false);
    expect(attrs.has('data-theme-font')).toBe(false);
    expect(saved.has(KEY)).toBe(false);
  });
});
