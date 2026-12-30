import React from 'react';
import { createRoot } from 'react-dom/client';
import { ApprovalBar } from '../apps/desktop/src/renderer/components/agent-console/ApprovalBar';
import '../apps/desktop/src/renderer/styles.css';

// Synthetic prompts only: what the engine sends for each kind of web task
// prompt, drawn docked in a chat-width column. No host, bridge or network.
// On a revision without the cards the same prompts show as the plain bar.
const call = (id: string, input: Record<string, unknown>) => ({ id, name: 'browser', input: { mode: 'dedicated', ...input } });
const rows = [
  { name: 'task', call: call('t', { action: 'task', goal: 'Download November’s invoices', sites: ['fly.io', 'vercel.com'] }), reason: 'Web task: Download November’s invoices. Sites: fly.io, vercel.com. Nekko will work on these sites without asking at each step, and will still ask before paying, typing a password, sending, deleting or using another site.', webTask: { kind: 'task', goal: 'Download November’s invoices', sites: ['fly.io', 'vercel.com'] } },
  { name: 'stop: pay', call: call('p', { action: 'click', selector: '@e9' }), reason: 'This would spend money: click "Pay $11.40 now" on fly.io.', webTask: { kind: 'stop', stop: 'pay', host: 'fly.io', step: 'click "Pay $11.40 now"' } },
  { name: 'stop: send', call: call('s', { action: 'click', selector: '@e4' }), reason: 'This would send or post something: click "Send reply" on vercel.com.', webTask: { kind: 'stop', stop: 'send', host: 'vercel.com', step: 'click "Send reply"' } },
  { name: 'stop: another site, signed in', call: call('o', { action: 'navigate', url: 'https://mail.example.com/inbox' }), reason: 'Use mail.example.com for this web task? It is not one of the sites you approved, and Nekko’s browser is signed in there.', webTask: { kind: 'stop', stop: 'site', host: 'mail.example.com', step: 'navigate', signedIn: true } },
  { name: 'download: a document', call: call('d', { action: 'click', selector: '@e3' }), reason: 'Save invoice-2026-11.pdf (118 KB) from fly.io to /Users/me/Documents/taxes?', webTask: { kind: 'download', name: 'invoice-2026-11.pdf', host: 'fly.io', bytes: 120000, safe: true, folder: '/Users/me/Documents/taxes', rule: true } },
  { name: 'download: a program', call: call('x', { action: 'click', selector: '@e7' }), reason: 'Save flyctl-installer.pkg (38.2 MB) from fly.io to /Users/me/Documents/taxes? This kind of file can run or unpack other files, so Nekko always asks before saving it.', webTask: { kind: 'download', name: 'flyctl-installer.pkg', host: 'fly.io', bytes: 40055000, safe: false, folder: '/Users/me/Documents/taxes', rule: false } },
  { name: 'sign in', call: call('i', { action: 'sign_in' }), reason: 'Nekko needs you to sign in to fly.io. A window will open on its page. Sign in, then close the window. Nekko cannot see the page while the window is open, and the sign-in is kept on this computer only.', webTask: { kind: 'sign_in', host: 'fly.io' } },
];
const Bar = ApprovalBar as unknown as React.ComponentType<Record<string, unknown>>;

createRoot(document.getElementById('root')!).render(
  <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 24 }} data-evidence-route="web-task-cards">
    <section style={{ maxWidth: 920, display: 'flex', flexDirection: 'column', gap: 6 }}>
      {rows.map((r) => (
        <div key={r.name} data-evidence-row={r.name}>
          <p className="text-2xs text-ink-faint">{r.name}</p>
          <Bar docked approval={{ call: r.call, reason: r.reason, severity: 'high', webTask: r.webTask }} onDecide={async () => {}} onChooseWebTask={async () => {}} />
        </div>
      ))}
    </section>
  </main>,
);
