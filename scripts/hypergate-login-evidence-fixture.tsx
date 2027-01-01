import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../apps/desktop/src/renderer/store';
import { Markdown } from '../apps/desktop/src/renderer/components/Markdown';
import { ChatCodeRun } from '../apps/desktop/src/renderer/components/ChatCodeRun';
import '../apps/desktop/src/renderer/styles.css';

// Synthetic reply and a pretend running Hypergate. No host, credentials, terminals or network.
const evidence = { opened: null as string | null, filed: [] as string[] };
const nekko = new Proxy({}, {
  get: (_t, k: string) =>
    k === 'requestHypergateLogin'
      ? (service: string) => { evidence.filed.push(service); return Promise.resolve({ filed: true, allowed: false, shown: 'window' }); }
      : k.startsWith('on') ? () => () => {} : () => Promise.resolve([]),
});
Object.assign(window, { nekko, evidence });
useStore.setState({
  hypergate: { url: 'http://localhost:7777/mcp', uiUrl: 'http://localhost:7777/', servers: 3, version: '1.12.0', port: 7777, agent: 'nekko-agent' },
  openHypergatePane: (hash?: string) => { (window as any).evidence.opened = hash ?? ''; },
} as any);
const reply = [
  'GitHub CLI is signed out. In PowerShell, run:',
  '```powershell\ngh auth login --web\n```',
  'For the first npm publish, sign in to npm:',
  '```powershell\nnpm login --auth-type=web\n```',
  'Then check the open pull requests:',
  '```powershell\ngh pr list\n```',
].join('\n\n');
createRoot(document.getElementById('root')!).render(
  <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 24 }}>
    <ChatCodeRun.Provider value={{ sessionId: 'fixture' }}>
      <div data-reply><Markdown text={reply} runnable /></div>
    </ChatCodeRun.Provider>
  </main>,
);
