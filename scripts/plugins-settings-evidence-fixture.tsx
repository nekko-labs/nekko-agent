import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CatalogPlugin, InstalledPlugin, PluginCatalog, PluginInspection } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { ConsentSheet, PluginsSettings } from '../apps/desktop/src/renderer/components/PluginsSettings';
import '../apps/desktop/src/renderer/styles.css';

// No engine: plugins:* answers come from here, as nekkod would send them.
const plugin = (id: string, name: string, level: InstalledPlugin['level'], version: string, enabled: boolean, verified = false): InstalledPlugin =>
  ({ id, name, level, version, enabled, verified, permissions: [], contentHash: 'h', fingerprint: 'f', installedAt: 0, showsLevel: true });
let installed: InstalledPlugin[] = [
  plugin('nekko.deep-sea', 'Deep sea', 'style', '1.0.0', true, false),
  plugin('nekko.review-kit', 'Review kit', 'mod', '0.4.1', true),
  plugin('com.example.status-bar', 'My status bar', 'full', '0.1.0', false),
  { ...plugin('com.example.git-bar', 'Git bar', 'mod', '0.2.0', true), source: { kind: 'git', url: 'https://github.com/davide/git-bar', ref: 'main', commit: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' } },
];

// The catalog as nekkod lists it: fixture pictures stand in for each plugin's preview.png.
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const entry = (id: string, name: string, level: CatalogPlugin['releases'][0]['level'], categories: string[], description: string, over: Partial<CatalogPlugin> = {}, version = '1.0.0'): CatalogPlugin => ({
  id, source: { repo: 'nekko-labs/nekko-agent', path: `plugins/${id.replace('nekko.', '')}` }, description, categories,
  releases: [{ version, commit: 'a'.repeat(40), level, name, permissions: [] }],
  available: { version, level, commit: 'a'.repeat(40) }, ...over,
});
const CATALOG: CatalogPlugin[] = [
  entry('nekko.ide', 'IDE', 'style', ['themes'], 'Dark and light themes in the style of a code editor, with matching code colours.', { featured: true, added: day(40), preview: 'preview.png', screenshots: ['shots/light.png'], license: 'MIT', homepage: 'https://nekko.example/ide', releases: [{ version: '1.0.0', commit: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', level: 'style', name: 'IDE', minimumNekko: '0.42.0', permissions: [], files: [{ path: 'nekko.json', sha256: 'a', size: 1 }, { path: 'README.md', sha256: 'b', size: 1 }] }], available: { version: '1.0.0', level: 'style', commit: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' } }),
  entry('nekko.italiano', 'Italiano', 'style', ['languages'], "Nekko Agent in Italian. Words it doesn't have yet stay in English.", { featured: true, added: day(30), preview: 'preview.png' }),
  entry('nekko.getsu', 'Getsu', 'mod', ['panels'], 'A Getsu panel beside your chats, and a command to send it what you are working on.', { featured: true, added: day(20), preview: 'preview.png' }),
  entry('nekko.review-kit', 'Review kit', 'mod', ['skills'], 'Skills for reviewing a pull request: read the diff, list the risks, write the review.', { featured: true, added: day(25), installed: '0.4.1' }, '0.5.0'),
  entry('nekko.paper', 'Paper', 'style', ['themes'], 'A warm light theme, like reading on paper.', { added: day(0), preview: 'preview.png' }),
  entry('nekko.deep-sea', 'Deep sea', 'style', ['themes'], 'Blue-green dark theme, easy on the eyes at night.', { added: day(2), preview: 'preview.png', installed: '1.0.0' }),
  entry('nekko.linear', 'Linear', 'mod', ['connectors'], 'A connector: the agent reads and updates your Linear issues. Signs in on the web.', { added: day(3) }),
  entry('nekko.focus', 'Focus', 'mod', ['layouts'], 'One chat in the middle of the Agents page, nothing else.', { added: day(8) }),
  entry('nekko.retro', 'Retro', 'style', ['themes'], 'Warm, low-contrast dark colours from old terminals.', { added: day(60), preview: 'preview.png' }),
];
let gitFail = false;
let catalogMode: 'ok' | 'offline' | 'empty' | 'unavailable' = 'ok';
const THEMES: Record<string, [string, string, string, string, string, string]> = {
  'nekko.ide': ['#1e1f24', '#17181c', '#c9ccd3', '#4f9cf7', '#c792ea', '#9ccc65'],
  'nekko.paper': ['#f6f1e7', '#ece4d4', '#3a3226', '#b5552b', '#8f6a2a', '#56794a'],
  'nekko.deep-sea': ['#0f2430', '#0b1c26', '#cfe6ef', '#43c6b8', '#7fb4ff', '#ffd479'],
  'nekko.retro': ['#282828', '#1d2021', '#ebdbb2', '#fabd2f', '#fb4934', '#b8bb26'],
};
// A mini app window in the theme's colours, or a few words for a language, as a picture would show it.
const picture = (id: string, path = 'preview.png') => {
  const t = THEMES[path === 'preview.png' ? id : 'nekko.paper'];
  const svg = t
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="#8a8f98" fill-opacity=".18"/><rect x="26" y="22" width="268" height="178" rx="8" fill="${t[0]}"/><rect x="26" y="22" width="60" height="178" rx="8" fill="${t[1]}"/><g fill="${t[2]}" fill-opacity=".4"><rect x="36" y="56" width="38" height="6" rx="3"/><rect x="36" y="72" width="30" height="6" rx="3"/><rect x="104" y="70" width="170" height="6" rx="3"/><rect x="104" y="104" width="120" height="6" rx="3"/></g><rect x="36" y="38" width="42" height="6" rx="3" fill="${t[3]}"/><rect x="104" y="48" width="80" height="6" rx="3" fill="${t[4]}"/><rect x="104" y="88" width="110" height="6" rx="3" fill="${t[5]}"/><rect x="100" y="160" width="190" height="24" rx="6" fill="${t[1]}"/></svg>`
    : id === 'nekko.italiano'
      ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="#1f6680" fill-opacity=".14"/><text x="40" y="104" font-family="sans-serif" font-size="40" font-weight="600" fill="#6c6c77">Italiano</text><text x="40" y="136" font-family="sans-serif" font-size="14" fill="#6c6c77">Nuova chat · Impostazioni · Agenti</text></svg>'
      : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="#8a8f98" fill-opacity=".18"/><rect x="36" y="44" width="116" height="156" rx="6" fill="#1f6680" fill-opacity=".25"/><rect x="164" y="44" width="120" height="72" rx="6" fill="#fff" fill-opacity=".8"/><rect x="164" y="128" width="120" height="72" rx="6" fill="#fff" fill-opacity=".8"/></svg>';
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
};
const catalogAnswer = (): Promise<PluginCatalog> => {
  if (catalogMode === 'unavailable') return Promise.reject(new Error('offline'));
  const plugins = catalogMode === 'empty' ? [] : CATALOG.map((c) => ({ ...c, installed: installed.find((p) => p.id === c.id)?.version }));
  return Promise.resolve({ catalog: { name: 'Nekko plugins', owner: 'nekko-labs', official: true, plugins }, fetchedAt: Date.now() - 22 * 3600_000, ...(catalogMode === 'offline' ? { error: 'offline' } : {}) });
};
Object.assign(window, {
  nekko: new Proxy({}, {
    get: (_t, k: string) => {
      if (k === 'listPlugins') return () => Promise.resolve(installed);
      if (k === 'pluginCatalog') return () => catalogAnswer();
      if (k === 'pluginContributions') return () => Promise.resolve({ items: [{ kind: 'panel', id: 'com.example.status-bar:bar', part: 'bar', label: 'Status bar', detail: {}, from: { plugin: 'com.example.status-bar', name: 'My status bar', version: '0.1.0', level: 'full', verified: false } }], problems: [], safeMode: false });
      if (k === 'pluginSurfaces') return () => Promise.resolve({ items: [], slots: [], problems: [], safeMode: false });
      if (k === 'listInstalledSkills' || k === 'listExternalSkills') return () => Promise.resolve([]);
      if (k === 'inspectGitPlugin') return (url: string, ref?: string) => gitFail
        ? Promise.reject(new Error("Error invoking remote method 'plugins:inspectGit': Error: that repository has no nekko.json, so it is not a Nekko plugin"))
        : Promise.resolve({ ...SHEETS.mod, manifest: manifest('com.example.status-bar', 'Status bar', 'mod'), source: { kind: 'git', url, ...(ref ? { ref } : {}), commit: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' } });
      if (k === 'pluginCatalogImage') return (id: string, path: string) => Promise.resolve({ mime: 'image/png', dataUrl: picture(id, path) });
      if (k === 'inspectCatalogPlugin') return (id: string) => Promise.resolve({ consent: id === 'nekko.review-kit' ? { adds: ['A skill the agent can follow: review', 'A panel: Review queue'], asks: ['See your list of chats'], runs: [] } : { adds: ['2 themes: IDE Dark, IDE Light'], asks: [], runs: [] } });
      return k.startsWith('on') ? () => () => {} : () => Promise.resolve(null);
    },
  }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {}, settings: {} } as any);

// The app's own theme switch (Light Nekko or Dusk), not a bare attribute: loading the plugins applies the theme again.
Object.assign(window, { __gitFail: (f: boolean) => { gitFail = f; }, __theme: (t: 'light' | 'dark') => { useStore.setState({ settings: { theme: t } } as any); useStore.getState().applyTheme(); } });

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
  // Which engine answer the page gets, then a fresh page that asks for it.
  Object.assign(window, { __sheet: setSheet, __mode: (m: typeof catalogMode) => { catalogMode = m; setKey((k) => k + 1); }, __empty: () => { installed = []; catalogMode = 'empty'; setKey((k) => k + 1); } });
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
