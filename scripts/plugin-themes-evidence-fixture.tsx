import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppSettings } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { ThemePresetPicker } from '../apps/desktop/src/renderer/components/ThemePresetPicker';
import { PluginsSettings } from '../apps/desktop/src/renderer/components/PluginsSettings';
import '../apps/desktop/src/renderer/styles.css';

// No engine: what plugins:contributions would list for one Style plugin with two themes (#4327).
const from = { plugin: 'com.example.calm', name: 'Calm', version: '1.0.0', level: 'style' as const, verified: false };
const items = [
  { kind: 'theme', id: 'com.example.calm:calm-night', part: 'calm-night', detail: { id: 'calm-night', label: 'Calm night', mode: 'dark', accent: '#7fb3a8', accent2: '#c9a86a', swatch: ['#7fb3a8', '#c9a86a', '#10201c'], paper: '#0c1714', surface: '#132420', surface2: '#1a2e29', line: '#22382f', ink: '#e4efe9', inkSoft: '#a8bdb4', inkFaint: '#7f978d' }, from },
  { kind: 'theme', id: 'com.example.calm:calm-day', part: 'calm-day', detail: { id: 'calm-day', label: 'Calm day', mode: 'light', accent: '#2f6f62', accent2: '#8a6a2a', swatch: ['#2f6f62', '#8a6a2a', '#f3f7f4'], paper: '#f6faf7', surface: '#ffffff', surface2: '#e9f1ec', line: '#dbe6e0' }, from },
];
const withPlugins = new URLSearchParams(location.search).get('plugins') !== '0';
const installed = withPlugins ? [{ id: 'com.example.calm', name: 'Calm', version: '1.0.0', level: 'style', enabled: true, verified: false, permissions: [], contentHash: 'h', fingerprint: 'f', installedAt: 0 }] : [];
Object.assign(window, {
  nekko: new Proxy({}, { get: (_t, k: string) =>
    k === 'pluginContributions' ? () => Promise.resolve({ items: withPlugins ? items : [], problems: [], safeMode: false })
      : k === 'listPlugins' ? () => Promise.resolve(installed)
        : k.startsWith('on') ? () => () => {} : () => Promise.resolve(null) }),
});
try { localStorage.clear(); } catch {}
const initial = { theme: 'light', themePreset: 'x-plum-white' } as unknown as AppSettings;
useStore.setState({ pushToast: () => {}, settings: initial, settingsLoaded: false } as any);
void useStore.getState().loadPluginThemes();

function Fixture() {
  const [settings, setSettings] = useState(initial);
  const update = (patch: Partial<AppSettings>) => setSettings((s) => {
    const next = { ...s, ...patch };
    useStore.setState({ settings: next });
    useStore.getState().applyTheme();
    return next;
  });
  return (
    <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 24 }}>
      <div className="mx-auto" style={{ maxWidth: 760 }}>
        <h2 className="settings-group-title">Appearance</h2>
        <div data-evidence="picker"><ThemePresetPicker settings={settings} update={update} /></div>
        <h2 className="settings-group-title" style={{ marginTop: 40 }}>Plugins</h2>
        <PluginsSettings />
      </div>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
