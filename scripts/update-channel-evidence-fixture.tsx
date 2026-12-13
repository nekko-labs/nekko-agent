import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppSettings } from '@nekko-agent/shared';
import { useStore } from '../apps/desktop/src/renderer/store';
import { UpdatesSection } from '../apps/desktop/src/renderer/views/SettingsView';
import { UpdateProvider } from '../apps/desktop/src/renderer/components/UpdateBanner';
import '../apps/desktop/src/renderer/styles.css';

// Settings > Updates with an installed desktop app and no backend (decision 0178).
Object.assign(window, {
  nekko: new Proxy({}, {
    get: (_t, k: string) => {
      if (k === 'getAppInfo') return () => Promise.resolve({ version: '0.11.1000', edition: 'desktop', packaged: true });
      return k.startsWith('on') ? () => () => {} : () => Promise.resolve(null);
    },
  }),
});
try { localStorage.clear(); } catch {}
useStore.setState({ pushToast: () => {} } as any);

function Fixture() {
  const [settings, setSettings] = useState({ updates: { app: true } } as unknown as AppSettings);
  const update = (patch: Partial<AppSettings>) => setSettings((s) => ({ ...s, ...patch }));
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div data-evidence="settings" data-channel={(settings.updates as { channel?: string } | undefined)?.channel ?? 'unset'} className="mx-auto" style={{ maxWidth: 760 }}>
        <UpdateProvider><UpdatesSection settings={settings} update={update} /></UpdateProvider>
      </div>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
