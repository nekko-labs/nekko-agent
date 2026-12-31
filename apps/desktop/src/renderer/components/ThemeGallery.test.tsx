import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setPluginThemePresets, type AppSettings, type ThemePreset } from '@nekko-agent/shared';

vi.mock('../store.js', () => ({ useStore: Object.assign(() => undefined, { getState: () => ({}) }) }));
import { switchMode, ThemeGallery, ThemeLine } from './ThemeGallery.js';

const settings = (over: Partial<AppSettings> = {}) => ({ theme: 'light', themePreset: 'x-plum-white', ...over }) as AppSettings;
const theme = (id: string, mode: 'light' | 'dark', label: string, plugin = 'nekko.ide'): ThemePreset => ({ id: `${plugin}:${id}`, mode, label, accent: '#4d9df8', accent2: '#c792ea', swatch: ['#4d9df8'], paper: mode === 'dark' ? '#1e1f22' : '#ffffff', plugin: { id: plugin, name: 'IDE' } });
const gallery = (s: AppSettings, catalog: string[] = []) => renderToStaticMarkup(
  <ThemeGallery settings={s} update={() => {}} catalog={catalog.map((id) => ({ id })) as never} more={(c) => <i key={c.id} data-more={c.id} />} onManage={() => {}} />,
);
afterEach(() => setPluginThemePresets([]));

describe('Plugins › Themes (#5470)', () => {
  it('shows Nekko\'s themes, the seasonal ones, the plugins\' and the catalog\'s, with the one that is on', () => {
    setPluginThemePresets([theme('dark', 'dark', 'IDE Dark')]);
    const html = gallery(settings({ themePreset: 'x-forest-white' }), ['nekko.ambra']);
    const order = ['From Nekko', 'Seasonal', 'From your plugins', 'Get more'].map((t) => html.indexOf(`>${t}<`));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]))).toBe(true);
    expect(html.match(/role="radio"/g)).toHaveLength(11);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-checked="true"[^>]*data-theme-tile="x-forest-white"/);
    expect(html).toContain('data-more="nekko.ambra"');
  });

  it('draws a plugin\'s theme in its own mode and colours, and Nekko\'s in the mode in use', () => {
    setPluginThemePresets([theme('dark', 'dark', 'IDE Dark')]);
    const html = gallery(settings());
    expect(html).toMatch(/data-theme="dark" style="--paper:#1e1f22;--accent:#4d9df8"/);
    expect(html.match(/data-theme-icon="[^"]+"/g)).toEqual(
      ['cat', 'galaxy', 'terminal', 'mountain', 'flame', 'tree-evergreen', 'blueberry', 'wizard-hat', 'beanie'].map((name) => 'data-theme-icon="' + name + '"'),
    );
    expect(html).not.toContain('theme-custom-trigger');
    expect(html).not.toContain('theme-custom-reset');
  });

  it('selects Custom colors for a saved override and shows its controls before Seasonal', () => {
    const html = gallery(settings({ accent2: '#123456' }));
    expect(html).toMatch(/aria-checked="true"[^>]*data-theme-tile="custom"/);
    expect(html.indexOf('theme-custom-reset')).toBeGreaterThan(html.indexOf('data-theme-tile="custom"'));
    expect(html.indexOf('theme-custom-reset')).toBeLessThan(html.indexOf('>Seasonal<'));
  });

  it('leaves out the groups that are empty', () => {
    const html = gallery(settings());
    expect(html).not.toContain('From your plugins');
    expect(html).not.toContain('Get more');
  });

  it('switches a plugin\'s theme to its other version, and says so when there is none', () => {
    setPluginThemePresets([theme('dark', 'dark', 'IDE Dark'), theme('light', 'light', 'IDE Light'), theme('night', 'dark', 'Paper night', 'com.example.p')]);
    const ide = switchMode(settings({ theme: 'dark', themePreset: 'nekko.ide:dark' }), false);
    expect(ide).toEqual({ patch: { theme: 'light', themePreset: 'nekko.ide:light', accent: '#4d9df8', accent2: '#c792ea' } });
    const night = switchMode(settings({ theme: 'dark', themePreset: 'com.example.p:night' }), false);
    expect(night.patch.themePreset).toBe('system');
    expect(night.note).toBe('Paper night has no light version, so Nekko is on.');
    expect(switchMode(settings(), true).note).toBeUndefined();
  });

  it('Settings names the theme that is on and leads here', () => {
    expect(renderToStaticMarkup(<ThemeLine settings={settings({ themePreset: 'x-forest-white' })} />)).toContain('Forest, light');
    // Settings from before Nekko's theme had an id of its own.
    expect(renderToStaticMarkup(<ThemeLine settings={{ theme: 'dark' } as AppSettings} />)).toContain('Nekko, dark');
    expect(gallery({ theme: 'light' } as AppSettings)).toMatch(/aria-checked="true"[^>]*data-theme-tile="x-plum-white"/);
    setPluginThemePresets([theme('dark', 'dark', 'IDE Dark')]);
    const html = renderToStaticMarkup(<ThemeLine settings={settings({ theme: 'dark', themePreset: 'nekko.ide:dark' })} />);
    expect(html).toContain('IDE Dark<');
    expect(html).toContain('Plugins › Themes');
  });
});
