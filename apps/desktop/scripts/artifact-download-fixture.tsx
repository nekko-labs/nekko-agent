import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatArtifacts } from '../src/renderer/components/ChatArtifacts.js';
import { MarkdownSandbox } from '../src/renderer/components/Markdown.js';
import { useStore } from '../src/renderer/store.js';

const pdf = '/synthetic/Annual-Observatory-Survey-of-the-Northern-Sky-Field-Notes-2027.pdf';
const design = '/synthetic/nekko-designs/Interactive-Star-Atlas-Prototype-Exploring-the-Northern-Sky.html';
const remote = 'reports/Autumn-Meteor-Shower-Observation-Guide-and-Sample-Logbook.pdf';
const remotePage = 'reports/Northern-Sky-Atlas-Observatory-Map-and-Viewing-Guide.html';
const image = '/synthetic/nekko-designs/Northern-Sky-Star-Atlas-Hero-Illustration.svg';
const calls: unknown[][] = [];
const html = '<body style="background:#191d32;color:#ddd;font:50px system-ui;padding:60px"><h1>Star Atlas</h1><p>Synthetic observatory preview</p></body>';
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="160"><rect width="640" height="160" fill="#191d32"/><text x="32" y="100" fill="white" font-size="50">Star Atlas</text></svg>';
const previews: Record<string, string> = { [design]: html, [remotePage]: html, [image]: svg };
const bytes = 'JVBERi0xLjcKAP8KJSVFT0YK';
Object.assign(window, { showSaveFilePicker: undefined, fixture: { calls, pdf, remote, remotePage, bytes }, nekko: {
  listDir: async () => [],
  readFile: async (p: string, opts?: { copy?: boolean }) => {
    calls.push(['local', p, opts]);
    if (opts?.copy) return { truncated: false, bytesBase64: p === pdf ? bytes : btoa(previews[p]) };
    return { content: previews[p], binary: false, truncated: false };
  },
  readScopedFile: async (root: { sessionId: string }, p: string, opts?: { copy?: boolean }) => {
    calls.push(['scoped', root, p, opts]);
    if (opts?.copy && p === remotePage) throw new Error('permission-denied: synthetic denial');
    return { path: p, kind: p === remote ? 'binary' : 'text', name: p.split('/').pop(), content: previews[p], truncated: false, ...(opts?.copy ? { bytesBase64: bytes } : {}) };
  },
} });
useStore.setState({
  openFilePane: (p, id) => { calls.push(['open', p, id]); },
  openInLibrary: (p, id) => { calls.push(['library', p, id]); },
  pushToast: (kind, message) => { calls.push(['toast', kind, message]); },
});
const card = (path: string, title: string) => ({ path, title, filename: path.split('/').at(-1)! });
createRoot(document.getElementById('root')!).render(<main style={{ padding: 16, color: 'var(--ink)', background: 'var(--paper)', minHeight: '100vh' }}>
  <section id="remote"><h2 className="mb-2 text-base font-semibold">Connected computer</h2>
    <ChatArtifacts sessionId="@observatory:chat" artifacts={[card(remote, 'Meteor shower guide'), card(remotePage, 'Northern sky atlas')]} />
  </section>
  <section id="local"><h2 className="mb-2 mt-4 text-base font-semibold">This computer</h2>
    <ChatArtifacts sessionId="local-chat" artifacts={[card(design, 'Interactive star atlas'), card(pdf, 'Annual observatory survey'), card(image, 'Star atlas illustration')]} />
  </section>
  <section id="sandbox"><h2 className="mb-2 mt-4 text-base font-semibold">Sandbox</h2>
    <MarkdownSandbox.Provider value={true}><ChatArtifacts sessionId="sandbox-chat" artifacts={[card(pdf, 'Private host file')]} /></MarkdownSandbox.Provider>
  </section>
</main>);
