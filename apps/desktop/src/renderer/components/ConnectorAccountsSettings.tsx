import React from 'react';
import { openSettingsPage } from '../settingsPage.js';
import { useStore } from '../store.js';
import { ConnectorGrid } from './ConnectorGrid.js';
import { SettingsSection } from './SettingsSection.js';
import { tx } from '../texts.js';

/** The accounts and keys, on their Settings page: where every "Connect GitHub" in the app leads. */
export const openConnectorAccounts = () => openSettingsPage('connectors');

/**
 * Settings › Connectors and tools › Accounts (#5464): the accounts and keys Nekko signs in to other
 * apps with, in one list. Messaging and Gateways are
 * in Plugins › Connectors. Settings keeps every page mounted, so the accounts
 * are read only once this one is opened.
 */
export function ConnectorAccountsSettings({ active }: { active: boolean }) {
  const [opened, setOpened] = React.useState(active);
  React.useEffect(() => { if (active) setOpened(true); }, [active]);
  return (
    <SettingsSection id="connector-accounts" title={tx('Accounts')} help="The apps Nekko is signed in to. Their keys stay on this computer, and you can disconnect one here.">
      <div className="@container mt-(--q-group)">{opened && <ConnectorGrid />}</div>
      <p className="mt-(--q-section) text-xs text-ink-faint">
        Messaging and Gateways are in{' '}
        <button type="button" className="text-accent hover:underline" onClick={() => useStore.getState().setView('connectors')}>Plugins › Connectors</button>.
      </p>
    </SettingsSection>
  );
}
