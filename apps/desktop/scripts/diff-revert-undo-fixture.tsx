// The real Changes pane with a synthetic bridge: two edited files, a disk the fixture can
// change behind the pane's back (the agent editing again), and every write recorded.
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { FileChange } from '@nekko-agent/shared';
import { DiffPane } from '../src/renderer/components/DiffPane';
import { Toasts } from '../src/renderer/components/Toasts';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

const start = (): Record<string, FileChange> => ({
  '/repo/src/app.ts': { path: '/repo/src/app.ts', original: 'export const port = 3000;\nstart(port);', current: 'export const port = 8080;\nstart(port);\nlog("up");' },
  '/repo/README.md': { path: '/repo/README.md', original: '# Demo\n', current: '# Demo\n\nRuns on port 8080.\n' },
});
let disk = start();
const writes: string[] = [];
const listeners = new Set<(e: { sessionId: string }) => void>();
Object.assign(window, {
  nekko: {
    listChanges: async () => Object.values(disk),
    writeFile: async (path: string, content: string) => { writes.push(`${path}=${content.length}`); },
    acceptChange: async (_s: string, path: string) => { delete disk[path]; },
    acceptAllChanges: async () => { disk = {}; },
    onChangesUpdated: (fn: (e: { sessionId: string }) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
  },
  fixture: {
    writes,
    reset: () => { disk = start(); writes.length = 0; listeners.forEach((fn) => fn({ sessionId: 's' })); },
    agentEdits: (path: string) => { disk[path] = { ...disk[path], current: disk[path].current + '\n// again' }; },
  },
});
createRoot(document.getElementById('root')!).render(<><div style={{ height: 520 }}><DiffPane sessionId="s" /></div><Toasts /></>);
