import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { InstalledPlugin, PluginInspection } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { ConsentSheet, PluginsSettings } from '../apps/desktop/src/renderer/components/PluginsSettings';
import '../apps/desktop/src/renderer/styles.css';

// No engine: plugins:* answers come from here, as nekkod would send them.
const plugin = (id: string, name: string, level: InstalledPlugin['level'], version: string, enabled: boolean, verified = false): InstalledPlugin =>
  ({ id, name, level, version, enabled, verified, permissions: [], contentHash: 'h', fingerprint: 'f', installedAt: 0 });
let installed: InstalledPlugin[] = [
  plugin('com.example.auto-format', 'Auto format', 'full', '2.0.0', false),
  plugin('com.example.calm', 'Calm', 'style', '1.2.0', true, true),
  plugin('com.example.review-kit', 'Review kit', 'mod', '0.4.1', true),
];
Object.assign(window, {
  nekko: new Proxy({}, { get: (_t, k: string) => (k === 'listPlugins' ? () => Promise.resolve(installed) : k.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {}, settings: {} } as any);

const manifest = (id: string, name: string, level: InstalledPlugin['level'], version = '1.0.0') =>
  ({ format: 2, kind: 'plugin', id, name, version, level, author: { name: 'Example Labs' }, platforms: [], permissions: [], network: { hosts: [] }, contributes: {} }) as unknown as PluginInspection['manifest'];
const base = { levelReasons: [], contentHash: 'c', fingerprint: 'f', accessGrows: [], needsApproval: true };
const SHEETS: Record<string, PluginInspection> = {
  style: { ...base, manifest: manifest('com.example.calm', 'Calm', 'style'), signature: { verified: true, keyId: 'nekko-2026' },
    consent: { adds: ['2 themes: Calm, Calm dusk', 'Changes which parts of Nekko show'], asks: [], runs: [] } },
  mod: { ...base, manifest: manifest('com.example.review-kit', 'Review kit', 'mod'), signature: { verified: false, reason: 'no SIGNATURES file' },
    consent: { adds: ['A panel: Review queue', 'A skill the agent can follow: review'], asks: ['See your list of chats', 'Reach the internet, only api.github.com'], runs: [] } },
  full: { ...base, manifest: manifest('com.example.auto-format', 'Auto format', 'full'), signature: { verified: false, reason: 'no SIGNATURES file' },
    consent: { adds: ['A connector: Notes'], asks: ["Use the agent's tools, such as commands and files, asking you first"], runs: ['Runs npx notes-mcp on this computer, for the Notes connector', 'Runs fmt.sh after the agent uses a tool'] } },
  update: { ...base, manifest: manifest('com.example.review-kit', 'Review kit', 'mod', '0.5.0'), signature: { verified: false, reason: 'no SIGNATURES file' },
    installed: plugin('com.example.review-kit', 'Review kit', 'mod', '0.4.1', true), accessGrows: ['Asks to read what your chats say'],
    consent: { adds: ['A panel: Review queue', 'A skill the agent can follow: review'], asks: ['See your list of chats', 'Read what your chats say', 'Reach the internet, only api.github.com'], runs: [] } },
};

function Fixture() {
  const [sheet, setSheet] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  Object.assign(window, { __sheet: setSheet, __empty: () => { installed = []; setKey((k) => k + 1); } });
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div data-evidence="page" className="mx-auto" style={{ maxWidth: 760 }}>
        <h2 className="settings-group-title">Plugins</h2>
        <PluginsSettings key={key} />
      </div>
      {sheet && <ConsentSheet inspection={SHEETS[sheet]} busy={false} onCancel={() => setSheet(null)} onInstall={() => {}} />}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
