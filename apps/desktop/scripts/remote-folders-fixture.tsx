import React from 'react';
import { createRoot } from 'react-dom/client';
import { FolderPicker } from '../src/renderer/components/FolderPicker';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

// Synthetic folders only (#5897): a chat on another computer ("gomi") picks that computer's folders.
const here = [{ id: 'ws_here', name: 'this-mac-project', path: '/Users/alex/code/this-mac-project', addedAt: 0 }];
const theirs = [
  { id: '@gomi:w1', name: 'billing-service', path: '/srv/code/billing-service', addedAt: 0 },
  { id: '@gomi:w2', name: 'atlas', path: '/srv/code/atlas', addedAt: 0 },
];
const calls: unknown[] = [];
Object.assign(window, { integration: { calls }, nekko: {
  computerRead: async (_id: string, channel: string, args: unknown[]) => { calls.push({ channel, args });
    if (channel === 'repos:list') return { providers: [{ kind: 'github' }], repos: [{ provider: 'github', id: '1', fullName: 'acme/storefront', cloneUrl: 'https://github.com/acme/storefront.git', webUrl: '', defaultBranch: 'main', private: true, description: 'The shop', updatedAt: '' }] };
    if (channel === 'repos:clone') return { workspaces: [], folderId: 'w3', path: '/srv/code/storefront' };
    return [{ id: 'w3', name: 'docs', path: String(args[0]), addedAt: 0 }]; },
  computerCatalog: async () => ({ providers: [], workspaces: [...theirs, { id: '@gomi:w3', name: 'docs', path: '/srv/code/docs', addedAt: 0 }] }),
  setSessionWorkspace: async (id: string, ws: string) => { calls.push({ setWorkspace: [id, ws] }); return null; },
  setSessionSupportingWorkspaces: async () => ({ id: '@gomi:s1', workspaceId: '@gomi:w3' }),
  pickFolder: async () => null, addWorkspaceByPath: async () => here, removeWorkspace: async () => here, getSession: async () => null,
} });
useStore.setState({
  settings: { workspaces: here, defaultWorkspaceIds: [], connectors: [], providers: [] } as never,
  computerCatalogs: { gomi: { providers: [], workspaces: theirs } } as never,
  sessions: [{ id: '@gomi:s1', title: 'New chat', workspaceId: '@gomi:w1', updatedAt: 0 }] as never,
  refreshSettings: async () => {}, refreshSessions: async () => {},
} as never);
createRoot(document.getElementById('root')!).render(
  <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 16 }}>
    <div className="card" style={{ maxWidth: 420, padding: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
      <span className="text-xs text-ink-faint">Folders (chat on gomi)</span>
      <div className="composer-folders min-w-0"><FolderPicker sessionId="@gomi:s1" session={null} onChange={() => {}} selectedSummary /></div>
    </div>
  </main>,
);
