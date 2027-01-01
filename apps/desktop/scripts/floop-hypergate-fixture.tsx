import React from 'react';
import { createRoot } from 'react-dom/client';
import { CONNECTOR_CATALOG, type ConnectorKind } from '@nekko-agent/shared';
import { ConnectorRow, connectorGridClass } from '../src/renderer/components/ConnectorGrid';
import { Group } from '../src/renderer/components/primitives';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

// The Floop row before and after it can connect through Hypergate, beside
// Todoist for scale. Synthetic only: no daemon, Hypergate or network.
Object.assign(window, { nekko: { fetchConnector: async () => [], updateSettings: async () => ({}) } });
useStore.setState({ settings: { connectorChatDefaults: [] } as never } as never);

const meta = (kind: ConnectorKind) => CONNECTOR_CATALOG.find((c) => c.kind === kind)!;
const noop = () => {};
const base = { compact: false, stage: 'closed' as const, token: '', fields: {}, busy: false, onStart: noop, onStage: noop, onToken: noop, onField: noop, onConnect: noop, onDisconnect: noop };

function Fixture() {
  return (
    <div className="@container p-8" style={{ maxWidth: 1000 }}>
      <Group title="Not connected" data-frame="closed">
        <div className={connectorGridClass(false)}>
          <ConnectorRow {...base} meta={meta('todoist')} connected={false} />
          <ConnectorRow {...base} meta={meta('floop')} connected={false} />
        </div>
      </Group>
      <Group title="Connected" data-frame="connected">
        <div className={connectorGridClass(false)}>
          <ConnectorRow {...base} meta={meta('todoist')} connected />
          {/* Old renderers ignore `config` and show the key-connected line. */}
          <ConnectorRow {...base} meta={meta('floop')} connected {...({ config: { kind: 'floop', connected: true, settings: { via: 'hypergate', account: 'Philip' } }, onCheck: noop } as object)} />
        </div>
      </Group>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Fixture />);
