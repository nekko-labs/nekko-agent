import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { SessionSummary } from '@nekko-agent/shared';
import { StatusBar } from '../apps/desktop/src/renderer/components/StatusBar';
import { useStore } from '../apps/desktop/src/renderer/store';
import { setChoice } from '../apps/desktop/src/renderer/simpleMode';
import '../apps/desktop/src/renderer/styles.css';

// No engine: a chat on a branch, one folder, a model with a window, and a CPU reading (#4959).
const session = { id: 's1', title: 'Fix the sign-in redirect', workspaceId: 'w1', modelId: 'claude-opus-5-5', transcriptTokens: 276 * 1024 } as unknown as SessionSummary;
Object.assign(window, {
  nekko: new Proxy({
    getGitStatus: async () => ({ repo: true, branch: 'main', dirtyCount: 0, ahead: 0, behind: 0, workspaceId: 'w1' }),
    getSystemStats: async () => ({ cpuPct: 23, cpuCores: 10, memUsedMB: 12000, memTotalMB: 32000 }),
    updateCustomizations: async () => ({}),
    onGitChanged: () => () => {},
  } as Record<string, unknown>, { get: (t, k: string) => t[k] ?? (() => Promise.resolve(null)) }),
});
useStore.setState({
  view: 'command', activeSessionId: 's1', sessions: [session],
  models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', contextLength: 1024 * 1024 }] as never,
  settings: { workspaces: [{ id: 'w1', name: 'sync-client', path: '/code/sync-client', addedAt: 0 }] } as never,
});

function Fixture() {
  const [, bump] = useState(0);
  Object.assign(window, { __bar: (on: boolean) => { setChoice('statusbar', on ? 'show' : null); bump((n) => n + 1); } });
  return (
    <div data-evidence="page" style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--paper)', color: 'var(--ink)' }}>
      <div style={{ padding: '12px 20px', fontWeight: 600 }}>Fix the sign-in redirect</div>
      <div style={{ flex: 1, padding: '0 20px', color: 'var(--ink-soft)', fontSize: 14 }}>
        <p>The redirect drops the return path when the session has expired.</p>
        <p style={{ color: 'var(--ink-faint)' }}>Reading the sign-in handler and its tests.</p>
      </div>
      <StatusBar />
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
