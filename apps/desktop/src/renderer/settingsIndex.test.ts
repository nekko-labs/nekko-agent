import { describe, expect, it, vi } from 'vitest';
import { setPluginThemePresets, themePresetFromPlugin, type AppSettings } from '@nekko-agent/shared';

vi.mock('./store.js', () => ({ useStore: { getState: () => ({}), setState: () => {} }, textScaleOf: (v?: number) => v ?? 100 }));
const { matchSettings, matchSettingsPages, SETTINGS_INDEX } = await import('./settingsIndex.js');

const ids = (q: string) => matchSettings(q).map((e) => e.id);

describe('command palette settings search', () => {
  it.each(['Your profile', 'Profiles', 'About you', 'Display name', 'Sign out'])('finds the profile panel for %s', (query) => {
    expect(matchSettingsPages(query).map((page) => page.group)).toContain('profile');
  });

  it('matches partial words in labels and keywords, every word required', () => {
    expect(ids('notif')).toContain('desktop-notifications');
    expect(ids('crash')).toEqual(['telemetry']);
    expect(ids('help impr')).toEqual(['telemetry']);
    expect(ids('git base')).toEqual(['git-baseline']);
    expect(ids('')).toEqual([]);
  });

  it('routes worktree settings to Git rather than Tools', () => {
    expect(matchSettingsPages('worktrees').map((page) => page.group)).toEqual(['git']);
    expect(matchSettings('git').filter((entry) => entry.id.startsWith('git-')).map((entry) => entry.group)).toEqual(['git', 'git']);
  });

  it('finds the Settings group that holds an unindexed section', () => {
    expect(matchSettingsPages('guardrail').map((p) => p.group)).toEqual(['safety']);
    expect(matchSettingsPages('simple').map((p) => p.group)).toEqual(['customize']);
  });

  it.each(['customize', 'appearance', 'theme', 'style', 'font size', 'accessibility', 'what shows', 'hide', 'simple', 'agents wall'])('routes %s to Customize', (query) => {
    expect(matchSettingsPages(query).map((page) => page.group)).toEqual(['customize']);
  });

  it('keeps the look under Customize, how the app behaves under General and the default chat mode under Safety', () => {
    const look = ['sidebar-plugins', 'background-animation', 'agent-activity-animation', 'mascot', 'text-size', 'density'];
    for (const id of look) expect(SETTINGS_INDEX.find((entry) => entry.id === id)?.group).toBe('customize');
    expect(SETTINGS_INDEX.filter((entry) => entry.group === 'general').map((entry) => entry.id).sort()).toEqual(
      ['auto-archive', 'chat-pane-action', 'close-behavior', 'confirm-deletions', 'language', 'low-memory', 'tips'],
    );
    expect(SETTINGS_INDEX.find((entry) => entry.id === 'warn-before-yolo')?.group).toBe('safety');
    expect(matchSettingsPages('chat modes').map((page) => page.group)).toEqual(['safety']);
    expect(matchSettingsPages('close window').map((page) => page.group)).toEqual(['general']);
    expect(SETTINGS_INDEX.find(entry => entry.id === 'telemetry')?.group).toBe('support');
    expect(matchSettingsPages('github star').map(page => page.group)).toEqual(['support']);
    expect(SETTINGS_INDEX.filter((entry) => entry.group === 'notifications').map((entry) => entry.id)).toEqual(['desktop-notifications', 'notify-when-needed']);
    expect(matchSettingsPages('notifications').map((page) => page.group)).toEqual(['notifications']);
    expect(matchSettingsPages('density').map((page) => page.group)).toEqual(['customize']);
    expect(matchSettingsPages('remote access').map((page) => page.group)).toEqual(['phone']);
  });

  it('reads Density as it is drawn: the theme\'s own until the person picks one', () => {
    const density = SETTINGS_INDEX.find((e) => e.id === 'density')!.control;
    if (density.kind !== 'select') throw new Error('select expected');
    setPluginThemePresets([themePresetFromPlugin({ kind: 'theme', id: 'com.example.ide:ide', part: 'ide', from: { plugin: 'com.example.ide', name: 'IDE', version: '1.0.0', level: 'style', verified: false },
      detail: { id: 'ide', label: 'IDE', mode: 'dark', accent: '#4d9df8', accent2: '#61afef', density: 'compact' } } as never)!]);
    const s = { theme: 'dark', themePreset: 'com.example.ide:ide', accent: '#4d9df8', accent2: '#61afef' } as unknown as AppSettings;
    expect(density.get(s)).toBe('compact');
    expect(density.get({ ...s, density: 'comfortable' })).toBe('comfortable');
    setPluginThemePresets([]);
    expect(density.get({} as AppSettings)).toBe('comfortable');
  });

  it('keeps sibling keys when a nested switch flips, and inverts Confirm deletions', () => {
    const s = { experimental: { memory: true }, skipDeleteConfirmation: true } as unknown as AppSettings;
    const design = SETTINGS_INDEX.find((e) => e.id === 'experimental-design')!.control;
    if (design.kind !== 'toggle') throw new Error('toggle expected');
    expect(design.set(true, s)).toEqual({ experimental: { memory: true, design: true } });
    const confirm = SETTINGS_INDEX.find((e) => e.id === 'confirm-deletions')!.control;
    if (confirm.kind !== 'toggle') throw new Error('toggle expected');
    expect(confirm.get(s)).toBe(false);
    expect(confirm.set(true, s)).toEqual({ skipDeleteConfirmation: false });
  });

  it('finds and restores the model-switch notice without changing other developer settings', () => {
    expect(ids('tokens')).toContain('model-switch-notice');
    expect(ids('effort')).toContain('model-switch-notice');
    const control = SETTINGS_INDEX.find(e => e.id === 'model-switch-notice')!.control;
    if (control.kind !== 'toggle') throw new Error('toggle expected');
    expect(control.get({} as AppSettings)).toBe(true);
    const settings = { developer: { serverControls: true, showContextChangeNotice: false } } as AppSettings;
    expect(control.get(settings)).toBe(false);
    expect(control.set(true, settings)).toEqual({ developer: { serverControls: true, showContextChangeNotice: true } });
  });

  it('gives every select a current value that is one of its options', () => {
    for (const e of SETTINGS_INDEX) {
      if (e.control.kind === 'select') expect(e.control.options.map((o) => o.value)).toContain(e.control.get({} as AppSettings));
    }
  });
});
