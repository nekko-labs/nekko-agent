import './wall-polish-chrome';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { BackgroundWork } from '../src/renderer/components/ClaudeBackgroundTasks';
import '../src/renderer/styles.css';

// Synthetic records only: the background-work list under a finished Claude
// Agent turn (#3781), in the states it shows. Each frame passes both the old
// `names` and the new `items`, so the same fixture renders an older renderer
// (NEKKO_TEST_REVISION) for the before shot.
Object.assign(window, { nekko: new Proxy({}, { get: (_t, key: string) => key.startsWith('on') ? () => () => {} : () => Promise.resolve(null) }) });

const agents = [
  { id: 's_a', title: 'Phase 4: Responses+Messages APIs', detail: 'Reviewing the tool result.' },
  { id: 's_b', title: 'Phase 3: ACP agents in chats', detail: 'Reviewing the tool result.' },
];
const running = [
  { id: 'b2', kind: 'command', name: 'Run ollama serve in background with logging', status: 'running', duration_ms: 754000 },
  { id: 'b3', kind: 'command', name: 'Run full tier 1 and tier 2 benchmark pipeline', status: 'running', duration_ms: 312000 },
  { id: 'b4', kind: 'watch', name: 'benchmark pipeline: failures, errors, phase changes', status: 'running', detail: 'Watching: 2 events so far' },
];
const failed = running.map((i) => i.id === 'b3' ? { ...i, status: 'failed', detail: 'exit code 1', duration_ms: undefined } : i);
const frames: { label: string; tasks: number; agents: typeof agents; items: any[] }[] = [
  { label: 'Background commands and a watch', tasks: 3, agents: [], items: running },
  { label: 'One command failed', tasks: 3, agents: [], items: failed },
  { label: 'Sub-agents and a command together', tasks: 3, agents, items: running.slice(0, 1) },
];

function Fixture() {
  return <div className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 20, display: 'grid', gap: 20 }}>
    {frames.map((f) => <section key={f.label} data-frame={f.label}>
      <h2 className="mb-2 text-2xs uppercase tracking-wide text-ink-faint">{f.label}</h2>
      {/* The old renderer takes names, the new one items. */}
      <BackgroundWork {...({ tasks: f.tasks, agents: f.agents, items: f.items, names: f.items.map((i) => i.name) } as any)} />
    </section>)}
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
