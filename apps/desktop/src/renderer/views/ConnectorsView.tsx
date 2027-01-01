import React from 'react';
import { connectorGridClass } from '../components/ConnectorGrid.js';
import { openConnectorAccounts } from '../components/ConnectorAccountsSettings.js';
import { ConfiguredMcpServers, HypergateConnector } from '../components/HypergateConnector.js';
import { MessagingChannels } from '../components/MessagingChannels.js';
import { ConnectorRequest } from '../components/ConnectorRequest.js';
import { Group, Row } from '../components/primitives/index.js';
import { CONNECTORS_GUIDE, PageGuideButton, PageIntro, usePageIntro } from '../components/PageIntro.js';

/**
 * Plugins › Connectors (#5464): what connects Nekko to other apps. The MCP
 * servers configured in Settings, the messaging channels (Telegram) that drive
 * chats, Gateways (Hypergate), a way to the accounts, which are in Settings ›
 * Connectors, and "Don't see yours?" to request a connector. The page around it
 * scrolls. `onAccounts` replaces the way to Settings where something is open over it.
 */
export function ConnectorsSection({ onAccounts = openConnectorAccounts }: { onAccounts?: () => void }) {
  const intro = usePageIntro('connectors');
  return (
    <div className="@container min-w-0" data-connectors-section>
      {intro.show && <PageIntro guide={CONNECTORS_GUIDE} onClose={intro.close} />}
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="min-w-0 flex-1 text-xl font-semibold">Connectors</h2>
        <PageGuideButton name="Connectors" onClick={intro.open} />
      </div>
      <p className="mt-(--q-tight) text-xs text-ink-soft">Anything that connects Nekko to another app.</p>
      <div className="mt-5 flex min-w-0 flex-col">
        <Group title="Accounts" data-connector-group="accounts">
          <div className="-mx-3">
            <Row
              stacked
              title="GitHub, Google, Slack, Linear and more"
              detail="Sign in or disconnect in Settings, with everything else Nekko has access to."
              trailing={<button type="button" className="btn mr-3" onClick={onAccounts} data-connector-accounts-open>Manage accounts</button>}
            />
          </div>
        </Group>
        <ConfiguredMcpServers />
        <Group title="Messaging" data-connector-group="messaging">
          <p className="text-xs text-ink-faint">
            Drive a chat from a messaging app. Only the chats you list can reach it.
          </p>
          <div className="mt-(--q-inline) grid grid-cols-1 gap-5 @3xl:grid-cols-2">
            <MessagingChannels />
          </div>
        </Group>
        <Group title="Gateways" data-connector-group="gateways">
          <div className={connectorGridClass()}>
            <HypergateConnector />
          </div>
        </Group>
        <ConnectorRequest />
      </div>
    </div>
  );
}
