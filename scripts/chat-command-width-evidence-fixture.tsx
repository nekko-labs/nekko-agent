import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../apps/desktop/src/renderer/components/Markdown';
import { ChatCodeRun } from '../apps/desktop/src/renderer/components/ChatCodeRun';
import '../apps/desktop/src/renderer/styles.css';

// Synthetic reply only. No host, credentials, terminals or network.
Object.assign(window, { nekko: new Proxy({}, { get: (_t, k: string) => k.startsWith('on') ? () => () => {} : () => Promise.resolve([]) }) });
// The third block is not a shell command: it should keep the full column width.
const reply = [
  'Your local npm session has expired. In PowerShell, run:',
  '```powershell\nnpm login --auth-type=web\n```',
  'Complete the browser authentication, then verify:',
  '```powershell\nnpm whoami\n```',
  'The bootstrap version lives in each package manifest:',
  '```json\n{ "name": "@nekko-agent/shared", "version": "0.12.1000-bootstrap.0", "publishConfig": { "access": "public", "provenance": true } }\n```',
].join('\n\n');
createRoot(document.getElementById('root')!).render(
  <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 24 }}>
    <ChatCodeRun.Provider value={{ sessionId: 'fixture' }}>
      <div data-reply><Markdown text={reply} runnable /></div>
    </ChatCodeRun.Provider>
  </main>,
);
