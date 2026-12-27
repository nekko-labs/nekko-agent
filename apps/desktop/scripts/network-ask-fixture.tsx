import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { NetworkAskListener } from '@nekko-agent/shared';
import { NetworkAskView } from '../src/renderer/components/NetworkAskDialog';
import { LocalRelayView, NetworkVisibilityView } from '../src/renderer/components/RemoteAccess';
import { useNetworkAsk } from '../src/renderer/networkAsk';
import '../src/renderer/styles.css';

// Synthetic: the window that explains Windows' network question, and the rows that wait for it.
// No host, daemon or firewall is touched.
Object.assign(window, { nekko: new Proxy({}, { get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : () => Promise.resolve(null)) }) });

function Fixture() {
  const [waiting, setWaiting] = useState<NetworkAskListener[]>([]);
  const [dialog, setDialog] = useState(false);
  const [mac, setMac] = useState(false);
  const answers: boolean[] = [];
  Object.assign(window, {
    integration: {
      answers,
      show: (ids: NetworkAskListener[], open: boolean, onMac = false) => {
        useNetworkAsk.setState({ mac: onMac, waiting: ids, later: ids, review: false });
        setWaiting(ids);
        setDialog(open);
        setMac(onMac);
      },
    },
  });
  return (
    <div className="bg-paper p-5" style={{ minHeight: '100vh' }}>
      <section className="card flex flex-col gap-6 p-5" data-rows>
        <LocalRelayView relay={{ available: true, enabled: true, running: false, port: 4400, tailnetIp: '100.101.102.103', tailnetName: 'studio.tail1234.ts.net' }} onToggle={() => {}} onLan={() => {}} />
        <NetworkVisibilityView vis={{ available: true, enabled: true, advertising: false }} onChange={() => {}} />
      </section>
      {dialog && <NetworkAskView waiting={waiting} mac={mac} onAnswer={(ok) => { (window as any).integration.answers.push(ok); }} />}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
