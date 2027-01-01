import React from 'react';
import { createRoot } from 'react-dom/client';
import { CLOUD_RELAY_URL } from '@nekko-agent/shared';
import { RemoteAccess } from '../src/renderer/components/RemoteAccess';
import '../src/renderer/styles.css';

// Settings > Remote access with both routes down, each for its own reason (#5161).
// Stub bridge only: no relay, nekkod or network.
const TAILNET = 'ws://gomi.tailfd6474.ts.net:4400';
const DIRECT_ERROR = "Can't find gomi.tailfd6474.ts.net";
const CLOUD_ERROR = 'No answer from nekko-agent-relay.fly.dev (timed out)';

const status = {
  enabled: true,
  relayUrl: TAILNET,
  alsoRelays: [CLOUD_RELAY_URL],
  room: 'room',
  hasKey: true,
  devices: [],
  connected: [],
  online: false,
  error: DIRECT_ERROR,
  relays: [
    { url: TAILNET, via: 'direct', online: false, error: DIRECT_ERROR },
    { url: CLOUD_RELAY_URL, via: 'cloud', online: false, error: CLOUD_ERROR },
  ],
};
const localRelay = { available: true, enabled: true, running: true, url: TAILNET, tailnetIp: '100.64.0.5', tailnetName: 'gomi.tailfd6474.ts.net' };
const cloud = { signedIn: true, account: { email: 'owner@example.com', plan: 'pro', canSync: true, features: { cloudRelay: true } } };

const bridge: any = {
  getRemoteStatus: async () => status,
  localRelayStatus: async () => localRelay,
  cloudStatus: async () => cloud,
  securityStatus: async () => ({ enabled: true }),
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'darwin', hostname: 'gomi' }),
  getRemotePairing: async () => null,
  networkVisibilityStatus: async () => ({ enabled: false }),
  getRemoteActivity: async () => [],
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: string) { if (k in t) return t[k]; if (k.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

createRoot(document.getElementById('root')!).render(
  <div className="h-full overflow-auto bg-paper p-5" style={{ width: 760 }} data-fixture="remote-access">
    <RemoteAccess />
  </div>,
);
