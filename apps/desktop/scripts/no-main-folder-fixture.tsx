import React from 'react';
import { createRoot } from 'react-dom/client';
import { FolderPicker } from '../src/renderer/components/FolderPicker';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

// #2403: the Environment menu's last row and the folder button, for a chat with a
// primary folder, one whose primary was cleared (supporting only) and one with no
// folders. Synthetic folders and a stub bridge only: no host, files or network.
const workspaces = [
  { id: 'ws_notes', name: 'design-notes', path: '/Users/alex/code/design-notes', addedAt: 0 },
  { id: 'ws_site', name: 'marketing-site', path: '/Users/alex/code/marketing-site', addedAt: 0 },
];
Object.assign(window, { nekko: {
  setSessionWorkspace: async () => null,
  setSessionSupportingWorkspaces: async () => null,
  pickFolder: async () => null,
  removeWorkspace: async () => workspaces,
  getSession: async () => null,
} });
useStore.setState({
  settings: { workspaces, defaultWorkspaceIds: [], connectors: [], providers: [] } as never,
  sessions: [
    { id: 'primary', title: 'With a main folder', workspaceId: 'ws_notes', supportingWorkspaceIds: ['ws_site'], updatedAt: 0 },
    { id: 'cleared', title: 'Main folder cleared', supportingWorkspaceIds: ['ws_notes', 'ws_site'], updatedAt: 0 },
    { id: 'none', title: 'No folders', updatedAt: 0 },
  ] as never,
  refreshSettings: async () => {}, refreshSessions: async () => {},
} as never);

const composer = (id: string, label: string) => (
  <div className="card" data-composer={id} style={{ maxWidth: 520, padding: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
    <span className="text-xs text-ink-faint" style={{ width: 150 }}>{label}</span>
    <div className="composer-folders min-w-0">
      <FolderPicker sessionId={id} session={null} onChange={() => {}} selectedSummary />
    </div>
  </div>
);

createRoot(document.getElementById('root')!).render(
  <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 16, paddingTop: 360, display: 'flex', flexDirection: 'column', gap: 12 }}>
    {composer('primary', 'With a main folder')}
    {composer('cleared', 'Main folder cleared')}
    {composer('none', 'No folders')}
  </main>,
);
