import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { InstalledPlugin } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { PluginsSettings } from '../apps/desktop/src/renderer/components/PluginsSettings';
import { StyleExportSheet } from '../apps/desktop/src/renderer/components/StyleExport';
import '../apps/desktop/src/renderer/styles.css';

// No engine: plugins:* answers come from here, as nekkod would send them (#4335).
const installed: InstalledPlugin[] = [
  { id: 'com.example.calm', name: 'Calm', level: 'style', version: '1.2.0', enabled: true, verified: true, permissions: [], showsLevel: true, contentHash: 'h', fingerprint: 'f', installedAt: 0 },
  { id: 'local.desk-setup', name: 'Desk setup', level: 'style', version: '1.20261208.160501', enabled: true, verified: false, permissions: [], showsLevel: true, contentHash: 'h', fingerprint: 'f', installedAt: 0 },
];
const exports: unknown[] = [];
const answers: Record<string, (...a: any[]) => unknown> = {
  listPlugins: () => installed,
  claudeCodePlugins: () => [],
  pluginContributions: () => ({ items: [], problems: [], safeMode: false }),
  listExternalSkills: () => [],
  listInstalledSkills: () => [],
  exportStylePlugin: (opts: unknown) => { exports.push(opts); return { id: 'local.my-setup', fileName: 'my-setup.nekko', data: 'UEs=' }; },
};
Object.assign(window, {
  __exports: exports,
  nekko: new Proxy({}, { get: (_t, k: string) => (k in answers ? (...a: any[]) => Promise.resolve(answers[k](...a)) : k.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {}, settings: { theme: 'light', themePreset: 'light' } } as any);
HTMLAnchorElement.prototype.click = function () { (window as any).__downloaded = this.download; };

function Fixture() {
  const [sheet, setSheet] = useState(false);
  Object.assign(window, { __sheet: setSheet });
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div data-evidence="page" className="mx-auto" style={{ maxWidth: 760 }}>
        <h2 className="settings-group-title">Plugins</h2>
        <PluginsSettings />
      </div>
      {sheet && <StyleExportSheet onClose={() => setSheet(false)} />}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
