// Synthetic only: no host, provider, settings or network access. A stub
// bridge answers every call with nothing, four chats' token rates are
// recorded beside two agents' programs, then the Running monitor (Agents open;
// Usage too, for a capture of the revision before they merged), the title-bar
// chip and the heavy-use toast are drawn.
import React from 'react';
import { createRoot } from 'react-dom/client';
(window as unknown as { nekko: unknown }).nekko = new Proxy({}, { get: (_t, key) => String(key).startsWith('on') ? () => () => {} : String(key).startsWith('list') ? async () => [] : async () => null });
localStorage.setItem('nekko.running.open', JSON.stringify(['usage', 'agents']));
import { RunningMonitor } from '../src/renderer/components/RunningMonitor';
import { ResourceHud } from '../src/renderer/components/ResourceMonitor';
import { Toasts } from '../src/renderer/components/Toasts';
import { useStore } from '../src/renderer/store';
import { recordCallUsage } from '../src/renderer/tokenRate';
import { burstMessage } from '../src/renderer/usageBurst';
import '../src/renderer/styles.css';
import '../src/renderer/components/monitorsDock.css';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';

useStore.setState({ sessions: [
  { id: 'cards', title: 'Artifact cards and Library bug', modelId: 'claude-opus-5-5' },
  { id: 'a1', title: 'Android half', parentSessionId: 'cards', modelId: 'claude-sonnet-5-5' },
  { id: 'a2', title: 'iPhone half', parentSessionId: 'cards', modelId: 'claude-sonnet-5-5' },
  { id: 'a3', title: 'Computer gate', parentSessionId: 'cards', modelId: 'claude-sonnet-5-5' },
  { id: 'release', title: 'iOS and Android release', modelId: 'claude-opus-5-5' },
  { id: 'compaction', title: 'Mobile compaction design', modelId: 'claude-opus-5-5' },
  { id: 'usage', title: 'Why is usage so high', modelId: 'claude-opus-5-5' },
  { id: 'android', title: 'Android build fix' },
] as never });
const burn = (sessionId: string, tokens: number) => recordCallUsage({ type: 'call_usage', sessionId, inputTokens: 2, cacheReadTokens: tokens, cacheWriteTokens: 0, outputTokens: 300 });
for (const [id, n] of [['cards', 1_200_000], ['a1', 1_000_000], ['a2', 800_000], ['a3', 400_000], ['release', 1_700_000], ['compaction', 1_500_000], ['usage', 300_000]] as const) burn(id, n);
useStore.getState().pushToast('info', burstMessage('Artifact cards and Library bug', { id: 'cards', perMin: 3_400_000, subagents: 3 }, { perMin: 650_000, minutes: 40 }), { action: { label: 'Open', run: () => {} } });

const view = { window: { bytes: 1.2 * 1024 ** 3, cpu: 4, count: 4 }, service: { bytes: 400 * 1024 ** 2, cpu: 1, count: 1, processes: [] }, groups: [
  { owner: { kind: 'chat', sessionId: 'cards' }, app: 'Claude Code', bytes: 17 * 1024 ** 2, cpu: 0, count: 1, processes: [{ pid: 31, name: 'claude', bytes: 17 * 1024 ** 2, cpu: 0, root: true }] },
  { owner: { kind: 'chat', sessionId: 'android' }, app: 'Codex', bytes: 395 * 1024 ** 2, cpu: 1, count: 3, processes: [{ pid: 41, name: 'codex', bytes: 395 * 1024 ** 2, cpu: 1, root: true }] },
] };
createRoot(document.getElementById('root')!).render(
  <main style={{ padding: 24, background: 'var(--paper)', color: 'var(--ink)', minHeight: '100vh', display: 'flex', gap: 32, alignItems: 'flex-start' }}>
    <div style={{ width: 320, padding: 12, background: 'var(--surface)', borderRadius: 12, boxShadow: 'var(--shadow-md)' }} data-fixture-panel>
      <RunningMonitor tasks={[]} running={new Set()} now={Date.now()} totalLabel="Running" initial={{ processes: { at: 0, view } as never, engine: { status: null, models: [] }, runners: [] }} />
    </div>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <div data-fixture-chip><ResourceHud placement="titlebar" /></div>
    </div>
    <Toasts />
  </main>,
);
