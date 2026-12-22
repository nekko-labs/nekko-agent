import React from 'react';
import { ConnectorGrid, connectorGridClass } from '../components/ConnectorGrid.js';
import { ConfiguredMcpServers, HypergateConnector } from '../components/HypergateConnector.js';
import { MessagingChannels } from '../components/MessagingChannels.js';
import { ConnectorRequest } from '../components/ConnectorRequest.js';
import { Group } from '../components/primitives/index.js';
import { CONNECTORS_GUIDE, PageGuideButton, PageIntro, usePageIntro } from '../components/PageIntro.js';

/**
 * Plugins › Connectors (#5464): anything that connects Nekko to another app.
 * The shared connector grid in its groups (also reused by the onboarding
 * integrations step in compact form), then the MCP servers configured in
 * Settings, the messaging channels (Telegram) that drive chats rather than
 * fetch context, Gateways (Hypergate), and last "Don't see yours?" to request
 * a connector (ConnectorRequest.tsx). The page around it scrolls.
 */
export function ConnectorsSection() {
  const intro = usePageIntro('connectors');
  return (
    <div className="@container min-w-0" data-connectors-section>
      {intro.show && <PageIntro guide={CONNECTORS_GUIDE} onClose={intro.close} />}
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="min-w-0 flex-1 text-xl font-semibold">Connectors</h2>
        <PageGuideButton name="Connectors" onClick={intro.open} />
      </div>
      <p className="mt-(--q-tight) text-xs text-ink-soft">Anything that connects Nekko to another app.</p>
      <div className="mt-5">
        <ConnectorGrid>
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
        </ConnectorGrid>
      </div>
    </div>
  );
}
