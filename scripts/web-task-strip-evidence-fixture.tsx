import React from 'react';
import { createRoot } from 'react-dom/client';
import { WebTaskStripView } from '../apps/desktop/src/renderer/components/agent-console/WebTaskStrip';
import '../apps/desktop/src/renderer/styles.css';

// Synthetic states only: what the window shell reports for a chat's web task,
// drawn in a chat-width column. No host, bridge or network.
const base = { active: true, host: 'fly.io', paused: false, takenOver: false, signingIn: false };
const rows = [
  { name: 'no task (nothing shows)', state: { ...base, active: false, host: '' } },
  { name: 'running', state: base },
  { name: 'paused', state: { ...base, paused: true } },
  { name: 'the person has the window', state: { ...base, takenOver: true } },
  { name: 'sign-in window open', state: { ...base, signingIn: true } },
  { name: 'a control that did not work', state: { ...base, host: 'dashboard.billing.a-long-subdomain.example.com' }, error: 'The sign-in window is open. Close it first.' },
];

createRoot(document.getElementById('root')!).render(
  <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 24 }} data-evidence-route="web-task-strip">
    <section style={{ maxWidth: 920, display: 'flex', flexDirection: 'column', gap: 6 }}>
      {rows.map((r) => (
        <div key={r.name} data-evidence-row={r.name}>
          <p className="text-2xs text-ink-faint">{r.name}</p>
          <WebTaskStripView state={r.state} onControl={() => {}} error={r.error} />
        </div>
      ))}
    </section>
  </main>,
);
