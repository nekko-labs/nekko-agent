import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReplyStatus } from '../apps/desktop/src/renderer/components/agent-console/ReplyStatus';
import '../apps/desktop/src/renderer/styles.css';

// Synthetic props only: the live reply status row in the states a turn passes
// through, in a chat-width column. No host, bridge, tools or network.
const rows: { name: string; props: React.ComponentProps<typeof ReplyStatus> }[] = [
  { name: 'tool', props: { streaming: true, status: 'Running 1 tool', iconState: 'terminal', elapsed: 25, tps: 0, out: 464, last: null } },
  { name: 'thinking', props: { streaming: true, status: 'Thinking', iconState: 'thinking', elapsed: 61, tps: 42.3, out: 1300, last: null, estimatedRate: true } },
  { name: 'working', props: { streaming: true, status: 'Nekko is sniffing around', iconState: 'idle', elapsed: 4, tps: 0, out: 0, last: null } },
  { name: 'quiet', props: { streaming: true, status: 'Waiting on 1 background task', iconState: 'idle', elapsed: 573, tps: 0, out: 2100, last: null, quiet: 'Last activity 4m 5s ago' } },
  { name: 'long', props: { streaming: true, status: 'Delegating Review the whole pull request for regressions', iconState: 'idle', elapsed: 3840, tps: 18.4, out: 48200, last: null } },
];

createRoot(document.getElementById('root')!).render(
  <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 24 }} data-evidence-route="reply-status">
    <section style={{ maxWidth: 720, display: 'flex', flexDirection: 'column', gap: 20 }}>
      {rows.map((r) => (
        <div key={r.name} data-evidence-row={r.name}>
          <p className="text-2xs text-ink-faint">{r.name}</p>
          <ReplyStatus {...r.props} />
        </div>
      ))}
    </section>
  </main>,
);
