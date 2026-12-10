import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { InstalledPlugin, McpServerStatus, PluginContribution, PluginInspection } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { ConsentSheet, PluginsSettings } from '../apps/desktop/src/renderer/components/PluginsSettings';
import { McpSection } from '../apps/desktop/src/renderer/views/SettingsView';
import { McpServerList } from '../apps/desktop/src/renderer/components/ChatControls';
import '../apps/desktop/src/renderer/styles.css';

// No engine: plugins:* and mcp:status answers come from here, as nekkod would send them (#4329).
const plugin = (id: string, name: string, level: InstalledPlugin['level'], over: Partial<InstalledPlugin> = {}): InstalledPlugin =>
  ({ id, name, level, version: '1.0.0', enabled: true, verified: false, permissions: [], showsLevel: true, contentHash: 'h', fingerprint: 'f', installedAt: 0, ...over });
const installed: InstalledPlugin[] = [
  plugin('com.example.calm', 'Calm', 'style', { verified: true }),
  plugin('com.example.notes', 'Notes kit', 'style', { showsLevel: false, connectors: [{ id: 'notes', name: 'Notes', local: true }] }),
  plugin('com.example.web', 'Web search', 'style', { connectors: [{ id: 'web', name: 'Web search', local: false, host: 'mcp.example.com' }] }),
  plugin('com.example.review-kit', 'Review kit', 'mod'),
];
const from = (p: InstalledPlugin) => ({ plugin: p.id, name: p.name, version: p.version, level: p.level, verified: p.verified });
const contributions: PluginContribution[] = [
  { kind: 'connector', id: 'com.example.notes:notes', part: 'notes', label: 'Notes', detail: { id: 'notes', name: 'Notes', command: 'node', args: ['server.js'] }, from: from(installed[1]) },
  { kind: 'connector', id: 'com.example.web:web', part: 'web', label: 'Web search', detail: { id: 'web', name: 'Web search', url: 'https://mcp.example.com/mcp' }, from: from(installed[2]) },
];
const status: McpServerStatus[] = [
  { id: 'm1', name: 'filesystem', connected: true, tools: [{ name: 'read' }, { name: 'write' }] },
  { id: 'com-example-notes-notes', name: 'Notes', connected: true, tools: [{ name: 'search' }, { name: 'add' }, { name: 'list' }], plugin: { id: 'com.example.notes', name: 'Notes kit', connector: 'notes' } },
  { id: 'com-example-web-web', name: 'Web search', connected: true, tools: [{ name: 'search' }], plugin: { id: 'com.example.web', name: 'Web search', connector: 'web' } },
];
const settings = { mcpServers: [{ id: 'm1', name: 'filesystem', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'], enabled: true }] };
const answers: Record<string, () => unknown> = {
  listPlugins: () => installed,
  pluginContributions: () => ({ items: contributions, problems: [], safeMode: false }),
  getMcpStatus: () => status,
  // Settings › Plugins refreshes the skill list after loading.
  listExternalSkills: () => [],
  listInstalledSkills: () => [],
};
Object.assign(window, {
  nekko: new Proxy({}, { get: (_t, k: string) => (k in answers ? () => Promise.resolve(answers[k]()) : k.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {}, settings, hypergate: null, refreshHypergate: async () => {} } as any);

const manifest = (id: string, name: string, level: InstalledPlugin['level']) =>
  ({ format: 2, kind: 'plugin', id, name, version: '1.0.0', level, author: { name: 'Example Labs' }, platforms: [], permissions: [], network: { hosts: [] }, contributes: {} }) as unknown as PluginInspection['manifest'];
const base = { levelReasons: [], contentHash: 'c', fingerprint: 'f', accessGrows: [], needsApproval: true, signature: { verified: false, reason: 'no SIGNATURES file' } };
const SHEETS: Record<string, PluginInspection> = {
  local: { ...base, manifest: manifest('com.example.notes', 'Notes kit', 'style'), showsLevel: false, connectors: [{ id: 'notes', name: 'Notes', local: true }],
    consent: { adds: ['A connector: Notes'], asks: [], runs: ['Runs node server.js on this computer, for the Notes connector'] } },
  remote: { ...base, manifest: manifest('com.example.web', 'Web search', 'style'), showsLevel: true, connectors: [{ id: 'web', name: 'Web search', local: false, host: 'mcp.example.com' }],
    consent: { adds: ['A theme: Paper', 'A connector: Web search'], asks: [], runs: ['Talks to mcp.example.com, for the Web search connector'] } },
};

function Fixture() {
  const [sheet, setSheet] = useState<string | null>(null);
  const [view, setView] = useState<'plugins' | 'mcp' | 'menu'>('plugins');
  Object.assign(window, { __sheet: setSheet, __view: setView });
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div data-evidence="page" className="mx-auto" style={{ maxWidth: 760 }}>
        {view === 'plugins' && <><h2 className="settings-group-title">Plugins</h2><PluginsSettings /></>}
        {view === 'mcp' && <McpSection settings={settings as any} update={() => {}} reload={async () => {}} />}
        {view === 'menu' && (
          <div className="card p-2 shadow-(--shadow-float)" style={{ width: 288 }} role="menu" aria-label="MCP servers" data-mcp-menu>
            <McpServerList />
          </div>
        )}
      </div>
      {sheet && <ConsentSheet inspection={SHEETS[sheet]} busy={false} onCancel={() => setSheet(null)} onInstall={() => {}} />}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
