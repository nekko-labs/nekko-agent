import './wall-polish-chrome';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ActivityGroup } from '../src/renderer/components/agent-console/ActivityGroup';
import { WatchSessionContext } from '../src/renderer/agentWatches';
import '../src/renderer/styles.css';

// Synthetic records only: a chat's shell commands as transcript rows (#3783).
// The live one is fed `tool_output_chunk` / `tool_task_started` events through a
// fake bridge (`terminalCard.emit`); nothing reaches a shell, engine or network.
const listeners = new Set<(e: any) => void>();
const bridge: any = {
  onAgentEvent: (fn: (e: any) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
  stopTask: async (...args: unknown[]) => { calls.push(['stopTask', ...args]); },
  backgroundTask: async (...args: unknown[]) => { calls.push(['backgroundTask', ...args]); },
  abortChat: async (...args: unknown[]) => { calls.push(['abortChat', ...args]); },
};
const calls: unknown[][] = [];
Object.assign(window, { nekko: new Proxy(bridge, { get(target, key: string) { if (key in target) return target[key]; if (key.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

const SESSION = 'chat-fixture';
// The live command started 12 minutes ago; the others ran earlier.
const at = Date.now() - 754_000;
const bench = { id: 'toolu_bench', name: 'Bash', input: { command: 'npm run bench -- --tier 1 --tier 2', description: 'Run full tier 1 and tier 2 benchmark pipeline' } };
const build = { id: 'toolu_build', name: 'Bash', input: { command: 'cargo build -p nekkod' } };
const test = { id: 'toolu_test', name: 'Bash', input: { command: 'npx vitest run src/renderer/components' } };
const sections = [
  { id: 'live', label: 'Running: the live card', items: [{ kind: 'tool', call: bench, startedAt: at }], streaming: true },
  { id: 'done', label: 'Finished: settled, opened', items: [{ kind: 'tool', call: build, startedAt: at, endedAt: at + 41_000, result: { toolCallId: build.id, output: '   Compiling nekkod v0.10.1004\n    Finished `dev` profile [unoptimized + debuginfo] target(s) in 41.2s' } }], streaming: false },
  { id: 'failed', label: 'Failed: settled, opened', items: [{ kind: 'tool', call: test, startedAt: at, endedAt: at + 9_000, failed: true, result: { toolCallId: test.id, isError: true, output: ' FAIL  src/renderer/components/ChatPane.test.tsx\n  × keeps the composer focused\nTest Files  1 failed | 48 passed (49)\nExit code 1' } }], streaming: false },
];

Object.assign(window, { terminalCard: {
  emit: (event: any) => listeners.forEach((fn) => fn({ sessionId: SESSION, ...event })),
  calls: () => calls,
} });

function Fixture() {
  return <WatchSessionContext.Provider value={SESSION}>
    <div className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 20, display: 'grid', gap: 24, alignContent: 'start' }}>
      {sections.map((s) => <section key={s.id} data-frame={s.id}>
        <h2 className="mb-2 text-2xs uppercase tracking-wide text-ink-faint">{s.label}</h2>
        <ActivityGroup items={s.items as any} streaming={s.streaming} />
      </section>)}
    </div>
  </WatchSessionContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
