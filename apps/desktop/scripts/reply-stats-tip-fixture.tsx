// Synthetic bridge only. No host, provider requests, credentials or external I/O.
// A reply's measurements and the detail shown on hover (one row per measurement).
// Run: NEKKO_FIXTURE=reply-stats-tip-fixture.tsx NEKKO_SANDBOX=reply-stats-tip-sandbox.cjs node chat-search-integration.cjs
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatMessage, TurnStats } from '@nekko-agent/shared';
(window as any).nekko = new Proxy({}, {
  get(_t: any, k: string) { if (k.startsWith('on')) return () => () => {}; return async () => null; },
});
window.localStorage.setItem('nekko.chatMode', 'expert');
import '../src/renderer/store';
import { MessageBubble } from '../src/renderer/components/agent-console/MessageBubble';
import { TitleTips } from '../src/renderer/components/TitleTips';
import '../src/renderer/styles.css';

const stats: TurnStats = {
  providerId: 'claude-code-demo', modelId: 'claude-opus-5-5', effort: 'medium',
  inputTokens: 156, cacheReadTokens: 13_920_634, cacheWriteTokens: 218_685, outputTokens: 62_380, outputMs: 1_190_000, wallMs: 1_198_000, calls: 1, steps: 84, stop: 'complete',
};
const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', content: 'Add ordering and reminders to the to-dos.', createdAt: 1 },
  { id: 'a1', role: 'assistant', content: 'Done: to-dos can be ordered and nested, and take due days, reminders and repeats.', createdAt: 2, turnStats: stats },
];

createRoot(document.getElementById('root')!).render(
  <div className="flex min-h-screen flex-col justify-end gap-5 bg-surface p-6 text-ink" style={{ width: '100%', maxWidth: 760 }} data-transcript>
    {messages.map((m) => <MessageBubble key={m.id} message={m} voice={m.role === 'assistant' ? 'reply' : undefined} chronological />)}
    <TitleTips />
  </div>,
);
