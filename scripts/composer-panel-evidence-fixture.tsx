import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../apps/desktop/src/renderer/store';
import { ChatPane } from '../apps/desktop/src/renderer/components/ChatPane';
import '../apps/desktop/src/renderer/styles.css';

// Composer-as-a-panel evidence (#4958). The style is read from localStorage
// ('nekko.composerStyle'), so the same fixture builds against main (which
// ignores it: the card) and against the branch.
const provider = { id: 'p', name: 'Anthropic', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1', enabled: true };
const models = [{ id: 'm', name: 'Opus 5.5', providerId: 'p', contextLength: 1000000 }, { id: 'm2', name: 'Sonnet 5.5', providerId: 'p', contextLength: 1000000 }];
const messages = [
  { id: 'u1', role: 'user', content: 'Requests to the sync service fail in bursts. Can you make the client retry more politely?', createdAt: 0 },
  { id: 'a1', role: 'assistant', content: 'The retry loop never backs off, so a flaky upstream gets hit at full speed. I added exponential backoff with jitter and a cap.', createdAt: 1 },
];
const stored: any = { id: 'chat-1', title: 'back-off-failed-requests', createdAt: 0, updatedAt: 1, providerId: 'p', modelId: 'm', messages, queue: [{ text: 'also add a test for the cap at 30 seconds' }] };
const { messages: _m, ...rest } = stored;
const summary: any = { ...rest, messageCount: 2, exchangeCount: 2, transcriptTokens: 1, stalled: false, recentTurns: [], prUrls: [], imageCount: 0 };
(window as any).nekko = new Proxy({
  getSession: async () => structuredClone(stored),
  listSessionSummaries: async () => [summary],
  getGitStatus: async () => ({ repo: false }),
  listModels: async () => models,
  updateCustomizations: async () => null,
} as any, { get: (t: any, k: string) => (k in t ? t[k] : k.startsWith('on') ? () => () => {} : async () => null) });
useStore.setState({ providers: [provider], models, sessions: [summary], activeProviderId: 'p' } as any);
createRoot(document.getElementById('root')!).render(<main data-evidence-route="chat" style={{ height: '100vh', width: '100vw' }} className="bg-paper"><ChatPane sessionId="chat-1" /></main>);
