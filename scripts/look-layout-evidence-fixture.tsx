import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CloudStatus, Customizations } from '@nekko-agent/shared';
import { YourLookSection } from '../apps/desktop/src/renderer/components/YourLookSection';
import '../apps/desktop/src/renderer/styles.css';

// No engine: the customizations document and the cloud status as nekkod sends them (#4335).
const doc: Customizations = {
  format: 1, pieces: { model: 'hide' },
  theme: { mode: 'dark', preset: 'midnight', accent: null, accent2: null, fontSans: null, fontMono: null, textScale: null },
  nav: { order: null, views: null }, placements: {}, deviceOnly: ['theme'],
} as Customizations;
const status = (on: boolean) => ({
  signedIn: true, oauthPending: false,
  sync: { enabled: on, phase: 'idle', kinds: { chats: true, library: true, prefs: on } },
} as unknown as CloudStatus);
let syncs = true;
Object.assign(window, {
  nekko: new Proxy({
    getCustomizations: async () => doc,
    cloudStatus: async () => status(syncs),
    onCustomizationsChanged: () => () => {},
    onCloudStatus: () => () => {},
    updateCustomizations: async () => doc,
  } as Record<string, unknown>, { get: (t, k: string) => t[k] ?? (() => Promise.resolve(null)) }),
});

function Fixture() {
  const [key, setKey] = useState(0);
  Object.assign(window, { __sheet: (offline: boolean) => { syncs = !offline; setKey((k) => k + 1); } });
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div data-evidence="page" className="mx-auto" style={{ maxWidth: 760 }}>
        <h2 className="settings-group-title">Look and layout</h2>
        <YourLookSection key={key} />
      </div>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
