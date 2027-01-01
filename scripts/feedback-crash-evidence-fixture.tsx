import React from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../apps/desktop/src/renderer/store';
import { FeedbackBody } from '../apps/desktop/src/renderer/components/FeedbackSheet';
import * as crashHelp from '../apps/desktop/src/renderer/crashHelp';
import '../apps/desktop/src/renderer/styles.css';

// Send feedback as the engine-crash offer opens it, no backend. On the base
// branch crashHelp has no `crashDescription`, so the sheet gets the summary only.
const info = { app: 'desktop', version: '0.10.1004', os: 'Windows', osVersion: '11', arch: 'x64', supportCode: '7F3A9-0C21B' };
Object.assign(window, {
  nekko: new Proxy({}, {
    get: (_t, k: string) => {
      if (k === 'feedbackInfo') return () => Promise.resolve(info);
      return k.startsWith('on') ? () => () => {} : () => Promise.resolve(null);
    },
  }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => '' } as never);

const crash = { exit: '0xC0000409', ranForMs: 12 * 60_000, lastError: "thread 'tokio-runtime-worker' panicked at crates/nekkod/src/chat.rs:120:9: index out of bounds: the len is 0 but the index is 0" };
const write = (crashHelp as { crashDescription?: (c: typeof crash, x: { screen?: string; model?: string }) => string }).crashDescription;
const description = write?.(crash, { screen: 'Agents', model: 'Qwen3 8B' });
const draft = { kind: 'improve' as const, summary: crashHelp.crashSummary(crash.exit), includeInfo: true, ...(description ? { description } : {}) };

createRoot(document.getElementById('root')!).render(<FeedbackBody onClose={() => {}} draft={draft} />);
