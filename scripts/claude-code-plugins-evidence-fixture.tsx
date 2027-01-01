import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ClaudeCodePlugin, InstalledPlugin, PluginInspection } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { ConsentSheet, PluginsSettings } from '../apps/desktop/src/renderer/components/PluginsSettings';
import '../apps/desktop/src/renderer/styles.css';

// No engine: plugins:* answers come from here, as nekkod would send them (#4331).
const installed: InstalledPlugin[] = [
  { id: 'com.example.calm', name: 'Calm', level: 'style', version: '1.2.0', enabled: true, verified: true, permissions: [], showsLevel: true, contentHash: 'h', fingerprint: 'f', installedAt: 0 },
  { id: 'claude.claude-plugins-official.commit-commands', name: 'commit-commands', level: 'mod', version: '1.0.0', enabled: true, verified: false, permissions: [], showsLevel: true, contentHash: 'h', fingerprint: 'f', installedAt: 0 },
];
const claude: ClaudeCodePlugin[] = [
  { name: 'commit-commands', marketplace: 'claude-plugins-official', version: '1.0.0', path: '/x/commit-commands', enabled: true, id: 'claude.claude-plugins-official.commit-commands', installedVersion: '1.0.0' },
  { name: 'security-guidance', marketplace: 'claude-plugins-official', version: '1.1.0', path: '/x/security-guidance', enabled: true, id: 'claude.claude-plugins-official.security-guidance' },
  { name: 'pr-review-toolkit', marketplace: 'claude-plugins-official', version: '2.0.0', path: '/x/pr-review-toolkit', enabled: false, id: 'claude.claude-plugins-official.pr-review-toolkit', installedVersion: '1.4.0' },
];
const answers: Record<string, () => unknown> = {
  listPlugins: () => installed,
  claudeCodePlugins: () => claude,
  pluginContributions: () => ({ items: [], problems: [], safeMode: false }),
  listExternalSkills: () => [],
  listInstalledSkills: () => [],
};
Object.assign(window, {
  nekko: new Proxy({}, { get: (_t, k: string) => (k in answers ? () => Promise.resolve(answers[k]()) : k.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {}, settings: {} } as any);

const inspection: PluginInspection = {
  manifest: { format: 2, kind: 'plugin', id: 'claude.claude-plugins-official.security-guidance', name: 'security-guidance', version: '1.1.0', level: 'full', author: { name: 'Anthropic' }, platforms: [], permissions: [], network: { hosts: [] }, contributes: {} } as unknown as PluginInspection['manifest'],
  levelReasons: [{ level: 'full', because: 'hooks' }], connectors: [], showsLevel: true, contentHash: 'c', fingerprint: 'f', accessGrows: [], needsApproval: true,
  signature: { verified: false, reason: 'no SIGNATURES file' },
  consent: {
    adds: ['A skill the agent can follow: review-security'],
    asks: [],
    runs: ['Runs python3 ${CLAUDE_PLUGIN_ROOT}/hooks/security_reminder.py before the agent uses a tool, only for edit_file|write_file'],
  },
  imported: { from: 'claude-code', notes: ['Left out its SessionStart hooks: Nekko has no such moment', 'Left out its agents: Nekko has no Claude Code subagents yet'] },
};

function Fixture() {
  const [sheet, setSheet] = useState(false);
  Object.assign(window, { __sheet: setSheet });
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div data-evidence="page" className="mx-auto" style={{ maxWidth: 760 }}>
        <h2 className="settings-group-title">Plugins</h2>
        <PluginsSettings />
      </div>
      {sheet && <ConsentSheet inspection={inspection} busy={false} onCancel={() => setSheet(false)} onInstall={() => {}} />}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
