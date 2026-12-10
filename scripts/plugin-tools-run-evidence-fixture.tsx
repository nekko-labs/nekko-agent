import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { InstalledPlugin, PluginInspection, PluginToolAsk } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { ConsentSheet, PluginsSettings } from '../apps/desktop/src/renderer/components/PluginsSettings';
import { PluginToolAskSheet } from '../apps/desktop/src/renderer/components/PluginToolAccess';
import '../apps/desktop/src/renderer/styles.css';

// No engine: plugins:* answers come from here, as nekkod would send them (#4334).
const installed: InstalledPlugin[] = [
  { id: 'com.example.calm', name: 'Calm', level: 'style', version: '1.2.0', enabled: true, verified: true, permissions: [], showsLevel: true, contentHash: 'h', fingerprint: 'f', installedAt: 0 },
  { id: 'com.example.sitebuilder', name: 'Site builder', level: 'full', version: '0.4.0', enabled: true, verified: false, permissions: ['tools:run'], showsLevel: true, contentHash: 'h', fingerprint: 'f', installedAt: 0 },
];
let access = { folders: ['/Users/someone/code/site', '/Users/someone/code/site-assets'], policy: 'ask' as const };
const asks: PluginToolAsk[] = [
  { id: 'ask_1', plugin: 'com.example.sitebuilder', name: 'Site builder', tool: 'bash', input: { command: 'npm run build && ls dist' }, reason: 'Run a tool', severity: 'medium' },
  { id: 'ask_2', plugin: 'com.example.sitebuilder', name: 'Site builder', tool: 'write_file', input: { path: 'dist/index.html' }, reason: 'Run a tool', severity: 'medium' },
];
let showAsks = false;
const answers: Record<string, (...a: any[]) => unknown> = {
  listPlugins: () => installed,
  claudeCodePlugins: () => [],
  pluginContributions: () => ({ items: [], problems: [], safeMode: false }),
  listExternalSkills: () => [],
  listInstalledSkills: () => [],
  pluginToolAccess: () => access,
  setPluginToolAccess: (_id: string, a: typeof access) => (access = a),
  pluginToolAsks: () => (showAsks ? asks : []),
};
const listeners = new Set<() => void>();
Object.assign(window, {
  nekko: new Proxy({}, {
    get: (_t, k: string) => k === 'onPluginToolAsks'
      ? (cb: () => void) => { listeners.add(cb); return () => listeners.delete(cb); }
      : k in answers ? (...a: any[]) => Promise.resolve(answers[k](...a)) : k.startsWith('on') ? () => () => {} : () => Promise.resolve(null),
  }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {}, settings: {} } as any);

const inspection: PluginInspection = {
  manifest: { format: 2, kind: 'plugin', id: 'com.example.sitebuilder', name: 'Site builder', version: '0.4.0', level: 'full', author: { name: 'Example Studio' }, platforms: ['desktop'], permissions: ['tools:run'], network: { hosts: [] }, contributes: {} } as unknown as PluginInspection['manifest'],
  levelReasons: [{ level: 'full', because: 'it asks to run tools' }], connectors: [], showsLevel: true, contentHash: 'c', fingerprint: 'f', accessGrows: [], needsApproval: true,
  signature: { verified: false, reason: 'no SIGNATURES file' },
  consent: { adds: ['A panel: Site builder'], asks: ["Use the agent's tools, such as commands and files, asking you first"], runs: [] },
};

function Fixture() {
  const [sheet, setSheet] = useState(false);
  Object.assign(window, { __sheet: setSheet, __asks: (on: boolean) => { showAsks = on; listeners.forEach((cb) => cb()); } });
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div data-evidence="page" className="mx-auto" style={{ maxWidth: 760 }}>
        <h2 className="settings-group-title">Plugins</h2>
        <PluginsSettings />
      </div>
      {sheet && <ConsentSheet inspection={inspection} busy={false} onCancel={() => setSheet(false)} onInstall={() => {}} />}
      <PluginToolAskSheet />
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
