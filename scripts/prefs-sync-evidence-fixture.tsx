import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CloudStatus } from '@nekko-agent/shared';
import { SyncKinds } from '../apps/desktop/src/renderer/components/cloud/SyncSettings';
import '../apps/desktop/src/renderer/styles.css';

// No engine: the status as nekkod's Nekko Cloud sends it, with Your look (#4335).
const status = (prefs: boolean): CloudStatus => ({
  signedIn: true, oauthPending: false, keysStoredIn: 'macOS Keychain',
  account: { email: 'you@example.com', plan: 'pro', canSync: true, features: { libraryCloud: true } },
  sync: {
    phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, lastSyncAt: null, error: null, progress: null,
    chats: 3, pushed: 0, pulled: 0, skipped: {}, fingerprint: null, joinCode: null, devices: [], usage: null,
    kinds: { chats: true, library: true, reusable: false, prefs },
  },
} as unknown as CloudStatus);
Object.assign(window, { nekko: new Proxy({}, { get: () => () => Promise.resolve(null) }) });

function Fixture() {
  const [on, setOn] = useState(true);
  Object.assign(window, { __sheet: (v: boolean) => setOn(!v) });
  return (
    <main className="bg-paper" style={{ minHeight: '100vh', padding: 24 }}>
      <div data-evidence="page" className="mx-auto" style={{ maxWidth: 760 }}>
        <h2 className="settings-group-title">Sync</h2>
        <SyncKinds status={status(on)} busy={false} act={async () => {}} />
      </div>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
