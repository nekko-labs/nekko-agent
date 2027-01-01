import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserSettings } from '../apps/desktop/src/renderer/components/BrowserSettings';
import '../apps/desktop/src/renderer/styles.css';

// Synthetic data only: the Settings > Browser panel with sign-ins, blocked
// sites and download choices, and the same panel on a fresh install. No host,
// bridge or network.
const full = { webTaskSites: async () => ['dash.cloudflare.com', 'fly.io', 'vercel.com'], webTaskSignOut: async () => {} };
const empty = { webTaskSites: async () => [], webTaskSignOut: async () => {} };
const Panel = BrowserSettings as unknown as React.ComponentType<Record<string, unknown>>;

createRoot(document.getElementById('root')!).render(
  <main className="bg-paper text-ink" style={{ minHeight: '100vh', padding: 24 }} data-evidence-route="browser-settings">
    <section style={{ maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 28 }}>
      <div data-evidence-row="in use">
        <p className="text-2xs text-ink-faint">in use</p>
        <Panel api={full} update={async () => {}} settings={{ webTaskBlockedSites: ['mail.example.com', 'mybank.example'], webTaskDownloads: { safeFiles: false, sites: ['fly.io'] } }} />
      </div>
      <hr className="border-line" />
      <div data-evidence-row="fresh install">
        <p className="text-2xs text-ink-faint">fresh install</p>
        <Panel api={empty} update={async () => {}} settings={{}} />
      </div>
    </section>
  </main>,
);
