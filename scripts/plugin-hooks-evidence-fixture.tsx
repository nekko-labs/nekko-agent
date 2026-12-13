import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { PluginContribution, PluginInspection } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { ConsentSheet } from '../apps/desktop/src/renderer/components/PluginsSettings';
import { HooksSection } from '../apps/desktop/src/renderer/views/SettingsView';
import '../apps/desktop/src/renderer/styles.css';

// No engine: plugins:contributions answers come from here, as nekkod would send them (#4330).
const from = { plugin: 'com.example.formatter', name: 'Formatter', version: '1.0.0', level: 'full' as const, verified: false };
const contributions: PluginContribution[] = [
  { kind: 'hook', id: 'com.example.formatter:fmt', part: 'fmt', label: 'Format files', detail: { id: 'fmt', name: 'Format files', event: 'PostToolUse', matcher: 'write_file|edit_file', command: './fmt.sh' }, from },
  { kind: 'hook', id: 'com.example.formatter:guard', part: 'guard', detail: { id: 'guard', event: 'PreToolUse', matcher: 'bash', command: './guard.sh' }, from },
];
const settings = { hooks: [{ id: 'hook_1', event: 'TurnEnd', name: 'Notify', matcher: '', command: 'say done', enabled: true }] };
Object.assign(window, {
  nekko: new Proxy({}, { get: (_t, k: string) => (k === 'pluginContributions' ? () => Promise.resolve({ items: contributions, problems: [], safeMode: false }) : k.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {}, settings } as any);

const inspection = {
  manifest: { format: 2, kind: 'plugin', id: from.plugin, name: 'Formatter', version: '1.0.0', level: 'full', author: { name: 'Example Labs' }, platforms: [], permissions: [], network: { hosts: [] }, contributes: {} } as unknown as PluginInspection['manifest'],
  levelReasons: [{ level: 'full' as const, because: 'hooks' }], connectors: [], showsLevel: true, contentHash: 'c', fingerprint: 'f', accessGrows: [], needsApproval: true,
  signature: { verified: false, reason: 'no SIGNATURES file' },
  consent: { adds: [], asks: [], runs: ['Runs ./fmt.sh after the agent uses a tool, only for write_file|edit_file', 'Runs ./guard.sh before the agent uses a tool, only for bash'] },
} satisfies PluginInspection;

function Fixture() {
  const [sheet, setSheet] = useState(false);
  Object.assign(window, { __sheet: setSheet });
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div data-evidence="page" className="mx-auto" style={{ maxWidth: 760 }}>
        <HooksSection settings={settings as any} update={() => {}} />
      </div>
      {sheet && <ConsentSheet inspection={inspection} busy={false} onCancel={() => setSheet(false)} onInstall={() => {}} />}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
