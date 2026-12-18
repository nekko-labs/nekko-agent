// Synthetic only: no host, provider, settings or network access. The live
// reply row with a token rate, at a wide and a narrow chat width. A revision
// without the rate ignores the `rate` prop, so the same fixture is the "before".
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReplyStatus } from '../src/renderer/components/agent-console/ReplyStatus';
import '../src/renderer/styles.css';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
const bars = [2, 3, 3, 5, 4, 6, 8, 9, 7, 10, 12, 14, 13, 16, 18, 17, 20, 22, 21, 24].map((n) => n * 70_000);
const rate = { perMin: 3_400_000, bars, total: 41_800_000, cached: 39_900_000, subagents: 3 };
const row = (width: number, id: string) => (
  <div id={id} style={{ width, padding: '16px 20px 16px 50px', background: 'var(--surface)', borderRadius: 16 }}>
    <ReplyStatus {...({ streaming: true, status: 'Running 2 tools', elapsed: 372, tps: 54, out: 18_400, last: null, iconState: 'terminal', rate } as never)} />
  </div>
);
createRoot(document.getElementById('root')!).render(
  <main style={{ padding: 24, background: 'var(--paper)', color: 'var(--ink)', minHeight: '100vh', display: 'flex', flexDirection: 'column', gap: 24 }}>
    {row(720, 'wide')}
    {row(400, 'narrow')}
  </main>,
);
