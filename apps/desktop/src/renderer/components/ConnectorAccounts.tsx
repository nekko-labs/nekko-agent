import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountProviderAvailability, ConnectorAccount, ConnectorKind } from '@nekko-agent/shared';
import { AccountProviderIcon, ConnectorIcon } from '../connectorIcons.js';
import { PlusIcon } from '../icons.js';
import { useStore } from '../store.js';
import { tx } from '../texts.js';
import { Group, Row, StatusDot, Toggle } from './primitives/index.js';
import { Avatar } from './ConnectorAccountParts.js';
import { ComposeRow } from './ConnectorAccountCompose.js';
import { ConnectorAccountWizard, type WizardStart } from './ConnectorAccountWizard.js';
import { CONNECTOR_CATALOG } from '@nekko-agent/shared';
import { ConnectorRow, type useConnectorSetup } from './ConnectorGrid.js';
import {
  ADD_WORD, CHOOSABLE, PROVIDER_BLURB, accountDetail, groupAccounts, kindLabel, onProducts, providerMeta, selectedIds, selectionSummary, servedByAccount, statusWord,
} from '../connectorAccounts.js';

type Setup = ReturnType<typeof useConnectorSetup>;

/** The signed-in accounts and which services this build can sign in to. */
export function useConnectorAccounts() {
  const [accounts, setAccounts] = useState<ConnectorAccount[]>([]);
  const [providers, setProviders] = useState<AccountProviderAvailability[] | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    void window.nekko.listConnectorAccounts().then((a) => { if (live.current) setAccounts(a); }).catch(() => {});
    void window.nekko.connectorAccountProviders().then((p) => { if (live.current) setProviders(p); }).catch(() => { if (live.current) setProviders([]); });
    return () => { live.current = false; };
  }, []);
  const reload = useCallback(async () => {
    const next = await window.nekko.listConnectorAccounts();
    if (live.current) setAccounts(next);
    return next;
  }, []);
  return { accounts, providers, setAccounts, reload };
}

export type ConnectorAccountsState = ReturnType<typeof useConnectorAccounts>;

/**
 * The top of Settings › Connectors: accounts grouped under their service, one
 * row each, Add account on the service's heading, and the services with no
 * account together under Not connected (design frames 1a and 1b). A key
 * connection a person already had stays here as a row labelled as a key.
 */
export function ConnectorAccountsSection({ state, setup }: { state: ConnectorAccountsState; setup: Setup }) {
  const { accounts, providers, setAccounts, reload } = state;
  const [wizard, setWizard] = useState<WizardStart | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  /** Rows that are on their way out: fading, then gone while the Undo toast waits. */
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const connectedKinds = useMemo(() => new Set<ConnectorKind>(setup.configs.filter((c) => c.connected && !servedByAccount(c)).map((c) => c.kind)), [setup.configs]);
  const visible = accounts.filter((a) => !hidden.has(a.id));
  const { groups, notConnected } = groupAccounts(visible, connectedKinds, providers);

  const unhide = (id: string) => {
    setLeaving((s) => { const n = new Set(s); n.delete(id); return n; });
    setHidden((s) => { const n = new Set(s); n.delete(id); return n; });
  };

  /** Removes the row at once and the account only once Undo has lapsed. */
  const remove = (a: ConnectorAccount) => {
    setOpenId(null);
    setLeaving((s) => new Set(s).add(a.id));
    setTimeout(() => setHidden((s) => new Set(s).add(a.id)), 160);
    useStore.getState().pushToast('info', `Removed ${a.account}`, {
      action: { label: 'Undo', run: () => unhide(a.id) },
      onEnd: (reason) => {
        if (reason === 'action') return;
        window.nekko.removeConnectorAccount(a.id).then(
          (next) => { setAccounts(next); unhide(a.id); },
          (e: Error) => { unhide(a.id); useStore.getState().pushToast('error', e.message || `Could not remove ${a.account}.`); },
        );
      },
    });
  };

  const reconnect = (a: ConnectorAccount) =>
    setWizard({ provider: a.provider, accountId: a.id, products: onProducts(a), at: 'browser' });

  return (
    <div className="mb-(--q-group) flex min-w-0 flex-col" data-connector-accounts>
      <div className="flex justify-end">
        <button className="btn btn-primary" onClick={() => setWizard({})}>
          <PlusIcon className="h-3.5 w-3.5" />Connect an account
        </button>
      </div>

      {groups.map((g) => {
        const meta = providerMeta(g.provider);
        return (
          <Group
            key={g.provider}
            data-account-provider={g.provider}
            title={<span className="flex items-center gap-2"><AccountProviderIcon provider={g.provider} size={16} />{meta.label}</span>}
            actions={(
              <button className="btn btn-ghost text-xs" onClick={() => setWizard({ provider: g.provider })}>
                <PlusIcon className="h-3 w-3" />{ADD_WORD[g.provider]}
              </button>
            )}
            className="mt-(--q-group)"
          >
            {g.accounts.map((a) => (
              <AccountRow
                key={a.id}
                account={a}
                open={openId === a.id}
                leaving={leaving.has(a.id)}
                onToggle={() => setOpenId(openId === a.id ? null : a.id)}
                onReconnect={() => reconnect(a)}
                onRemove={() => remove(a)}
                onUpdated={setAccounts}
                onWizard={setWizard}
                reload={reload}
              />
            ))}
            {g.keyKinds.map((kind) => {
              const rp = setup.rowProps(kind);
              return (
                <div key={kind} data-key-connection>
                  <span className="sr-only">Added with a key</span>
                  <ConnectorRow meta={CONNECTOR_CATALOG.find((item) => item.kind === kind)!} compact={false} {...rp} />
                </div>
              );
            })}
          </Group>
        );
      })}

      {notConnected.length > 0 && (
        <Group title="Not connected" className="mt-(--q-group)" data-connector-group="accounts-not-connected">
          {notConnected.map((p) => (
            <Row
              key={p}
              data-account-provider={p}
              leading={<AccountProviderIcon provider={p} size={20} />}
              title={providerMeta(p).label}
              detail={PROVIDER_BLURB[p]}
              trailing={<button className="btn" onClick={() => setWizard({ provider: p })}>Connect</button>}
            />
          ))}
        </Group>
      )}

      {wizard && (
        <ConnectorAccountWizard
          start={wizard}
          accounts={accounts}
          providers={providers}
          setup={setup}
          reload={reload}
          onClose={() => setWizard(null)}
        />
      )}
    </div>
  );
}

/** One account: who it is, the marks of what it serves, its state; opens to its products (frame 1b). */
function AccountRow({
  account, open, leaving, onToggle, onReconnect, onRemove, onUpdated, onWizard, reload,
}: {
  account: ConnectorAccount;
  open: boolean;
  leaving: boolean;
  onToggle: () => void;
  onReconnect: () => void;
  onRemove: () => void;
  onUpdated: (accounts: ConnectorAccount[]) => void;
  onWizard: (start: WizardStart) => void;
  reload: () => Promise<ConnectorAccount[]>;
}) {
  const state = statusWord(account);
  const on = onProducts(account);
  const color = state.tone === 'success' ? undefined : state.tone === 'warning' ? 'var(--warning-text)' : 'var(--danger-text)';
  return (
    <div
      data-account={account.id}
      style={{ opacity: leaving ? 0 : 1, transition: 'opacity 160ms var(--ease-out)' }}
      aria-hidden={leaving || undefined}
    >
      <Row
        stacked
        leading={<Avatar account={account} />}
        title={account.account}
        detail={accountDetail(account)}
        aria-expanded={open}
        onClick={onToggle}
        meta={(
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1" aria-label="Products">
              {on.map((k) => <ConnectorIcon key={k} kind={k} size={16} />)}
            </span>
            <span className="flex items-center justify-end gap-1" style={{ minWidth: 96, color }}>
              <StatusDot tone={state.tone} size={6} />{state.word}
            </span>
          </span>
        )}
        trailing={state.reconnect
          ? <button className="btn" onClick={onReconnect}>Reconnect</button>
          : <span className="px-2 text-ink-faint transition-transform" aria-hidden style={{ transform: open ? 'rotate(90deg)' : 'none', transitionDuration: 'var(--dur-med)' }}>›</span>}
      />
      <div className={`collapse-wrap ${open ? '' : 'collapsed'}`} aria-hidden={!open}>
        <div className="min-h-0 overflow-hidden">
          {open && <AccountPanel account={account} onUpdated={onUpdated} onWizard={onWizard} onRemove={onRemove} reload={reload} />}
        </div>
      </div>
    </div>
  );
}

/** An account opened: a switch per product, what each reads, Sign in again and Remove account. */
function AccountPanel({
  account, onUpdated, onWizard, onRemove, reload,
}: {
  account: ConnectorAccount;
  onUpdated: (accounts: ConnectorAccount[]) => void;
  onWizard: (start: WizardStart) => void;
  onRemove: () => void;
  reload: () => Promise<ConnectorAccount[]>;
}) {
  const meta = providerMeta(account.provider);
  const [error, setError] = useState('');
  const since = new Date(account.connectedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

  const setProduct = async (kind: ConnectorKind, next: boolean) => {
    const known = account.products[kind];
    // A product the sign-in never granted needs the service's consent first: sign in for just that.
    if (next && (!known || known.missing)) {
      onWizard({ provider: account.provider, accountId: account.id, products: [kind], at: 'browser' });
      return;
    }
    setError('');
    try {
      onUpdated(await window.nekko.updateConnectorAccount(account.id, { products: { [kind]: { on: next } } }));
    } catch (e) {
      setError((e as Error).message || 'Could not save that.');
    }
  };

  return (
    <div className="fade-in pb-2 pl-11 pr-3" data-account-panel>
      <Group title="Products" className="mt-2" data-panel-products>
        {meta.products.map((k) => {
          const p = account.products[k];
          const detail = p?.missing === 'declined' ? "Access wasn't allowed"
            : p?.missing === 'needs-admin' ? "Needs your admin's approval"
              : p?.on ? (k === 'slack' ? tx('Reads what you can see. Posts as you') : CHOOSABLE.has(k) ? readsWords(k, selectedIds(account, k)) : 'Everything') : undefined;
          return (
            <div key={k} data-product={k}>
            <Row
              leading={<ConnectorIcon kind={k} size={20} />}
              title={kindLabel(k)}
              detail={detail}
              trailing={(
                <span className="flex items-center gap-2 pr-2">
                  {p?.missing === 'declined' && (
                    <button className="btn" onClick={() => onWizard({ provider: account.provider, accountId: account.id, products: [k], at: 'browser' })}>Ask again</button>
                  )}
                  {p?.on && !p.missing && CHOOSABLE.has(k) && (
                    <button className="btn btn-ghost text-xs" onClick={() => onWizard({ provider: account.provider, accountId: account.id, products: [k], at: 'choose' })}>Choose</button>
                  )}
                  <Toggle value={Boolean(p?.on) && !p?.missing} onChange={(v) => void setProduct(k, v)} label={`${kindLabel(k)} on ${account.account}`} />
                </span>
              )}
            />
            {k === 'gmail' && <ComposeRow account={account} onUpdated={onUpdated} reload={reload} />}
            </div>
          );
        })}
      </Group>
      <p className="mt-2 px-3 text-xs text-ink-faint">{meta.label}{account.workspace ? ` · ${account.workspace}` : ''} · connected {since}</p>
      {error && <p className="px-3 pt-2 text-xs" style={{ color: 'var(--danger-text)' }} role="alert">{error}</p>}
      <div className="mt-3 flex gap-2 px-3">
        <button className="btn" onClick={() => onWizard({ provider: account.provider, accountId: account.id, products: onProducts(account), at: 'browser' })}>Sign in again</button>
        <button className="btn btn-ghost" style={{ color: 'var(--danger-text)' }} onClick={onRemove}>Remove account</button>
      </div>
    </div>
  );
}

/** "Everything", "2 folders": what an account's product reads. */
function readsWords(kind: ConnectorKind, ids: string[]): string {
  const s = selectionSummary(kind, ids);
  return s === 'All' ? 'Everything' : s;
}

