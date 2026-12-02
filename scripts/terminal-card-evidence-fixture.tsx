import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../apps/desktop/src/renderer/store';
import { WatchSessionContext } from '../apps/desktop/src/renderer/agentWatches';
import { ToolShellCard } from '../apps/desktop/src/renderer/components/agent-console/ToolShellCard';
import '../apps/desktop/src/renderer/styles.css';
import '@xterm/xterm/css/xterm.css';

// Synthetic tool calls only. No host, credentials, tools or network. Three
// states of an agent command's terminal card: a long command with no output,
// enough streamed output to scroll, and a finished command.
type Listener = (e: unknown) => void;
const listeners: Listener[] = [];
const answers: Record<string, unknown> = {};
Object.assign(window, {
  nekko: new Proxy({}, {
    get: (_t, k: string) => k === 'onAgentEvent'
      ? (fn: Listener) => { listeners.push(fn); return () => {}; }
      : k.startsWith('on') ? () => () => {} : () => Promise.resolve(k in answers ? answers[k] : []),
  }),
});
// Each theme loads fresh, so xterm reads its colours from the theme it shows.
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') || 'light';
const panels: string[] = [];
Object.assign(window, { terminalCardEvidence: { panels } });
useStore.setState({ terminals: [], settings: { workspaces: [], showTips: false }, openTerminalPane: (id: string) => panels.push(id) } as any);

const quiet = { id: 'quiet', name: 'Bash', input: { command: [
  'cd /workspace/demo',
  'npm run lint -- --quiet',
  'npm run typecheck',
  'npm run test:unit -- --changed',
  'npm run test:integration -- --changed',
  'npm run build -- --mode production',
  'npm run docs -- --outDir /workspace/demo/dist/docs',
  'npm run smoke -- --mode production --reporter verbose',
  'npm run package -- --outDir /workspace/demo/dist/preview',
  'find /workspace/demo/dist -type f -maxdepth 2 -print',
  "printf '%s\\n' 'Checks complete'",
].join(' && ') } };
const chatty = { id: 'chatty', name: 'Bash', input: { command: 'pnpm test:unit' } };
const done = { id: 'done', name: 'Bash', input: { command: 'git diff --stat' } };
const lines = Array.from({ length: 16 }, (_, i) => ` ✓ Check ${i + 1} passed\r\n`).join('');

function Label({ children }: { children: string }) {
  return <div className="mb-2 mt-6 text-2xs font-medium uppercase tracking-wide text-ink-faint">{children}</div>;
}

createRoot(document.getElementById('root')!).render(
  <WatchSessionContext.Provider value="s1">
    <main className="bg-paper text-sm text-ink" style={{ minHeight: '100vh', padding: 20, maxWidth: 860 }}>
      <Label>Running, nothing printed yet</Label>
      <div data-state="quiet"><ToolShellCard call={quiet} live /></div>
      <Label>Running, 16 lines streamed</Label>
      <div data-state="chatty"><ToolShellCard call={chatty} live /></div>
      <Label>Finished</Label>
      <div data-state="done"><ToolShellCard call={done} result={{ toolCallId: 'done', output: ' src/lib/server/devPanel.server.ts | 14 +++++++++-----\n 1 file changed, 9 insertions(+), 5 deletions(-)' }} live={false} /></div>
    </main>
  </WatchSessionContext.Provider>,
);
setTimeout(() => { for (const fn of listeners) fn({ type: 'tool_output_chunk', sessionId: 's1', toolCallId: 'chatty', chunk: lines }); }, 300);
