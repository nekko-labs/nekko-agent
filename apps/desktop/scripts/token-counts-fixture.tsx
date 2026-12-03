// Synthetic bridge only. No host, provider requests, credentials or external I/O.
// Reply measurements with large token counts: a long agent turn that read 1,146,000
// tokens (shown "1.14m in", not "1146k in") and one just under the thousands
// boundaries (13,900 in reads "13k", never rounded up to "14k").
// Run: NEKKO_FIXTURE=token-counts-fixture.tsx NEKKO_SANDBOX=token-counts-sandbox.cjs node chat-search-integration.cjs
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatMessage, ProviderConfig, TurnStats } from '@nekko-agent/shared';
(window as any).nekko = new Proxy({}, {
  get(_t: any, k: string) { if (k.startsWith('on')) return () => () => {}; return async () => null; },
});
// Measurements show in Expert mode.
window.localStorage.setItem('nekko.chatMode', 'expert');
import { useStore } from '../src/renderer/store';
import { MessageBubble } from '../src/renderer/components/agent-console/MessageBubble';
import '../src/renderer/styles.css';

useStore.setState({
  providers: [{ id: 'anthropic', kind: 'anthropic', label: 'Anthropic', enabled: true }] as unknown as ProviderConfig[],
});

const stats = (extra: Partial<TurnStats>): TurnStats =>
  ({ providerId: 'anthropic', modelId: 'claude-opus-5-5', inputTokens: 0, outputTokens: 0, outputMs: 60_000, wallMs: 240_000, calls: 40, steps: 39, stop: 'complete', ...extra });

const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', content: 'Refactor the settings store and update its tests.', createdAt: 1 },
  { id: 'a1', role: 'assistant', content: 'Done: the store is split into three slices and every test passes.', createdAt: 2, turnStats: stats({ inputTokens: 46_000, cacheReadTokens: 1_100_000, outputTokens: 18_700 }) },
  { id: 'u2', role: 'user', content: 'Rename the slice files.', createdAt: 3 },
  { id: 'a2', role: 'assistant', content: 'Renamed, and the imports follow.', createdAt: 4, turnStats: stats({ inputTokens: 13_900, outputTokens: 1_960, wallMs: 9_000, calls: 2, steps: 1 }) },
];

createRoot(document.getElementById('root')!).render(
  <div className="flex min-h-screen flex-col gap-5 bg-surface p-6 text-ink" style={{ width: '100%', maxWidth: 680 }} data-transcript>
    {messages.map((m) => <MessageBubble key={m.id} message={m} voice={m.role === 'assistant' ? 'reply' : undefined} chronological />)}
  </div>,
);
