import React, { useId, useState } from 'react';
import type { ConnectorChatDefault, ConnectorKind } from '@nekko-agent/shared';
import { addSnapshot, CONNECTOR_DEFAULT_LIMIT, sameSnapshot, saveConnectorChatDefaults, snapshotOf } from '../connectorChatDefaults.js';
import { useStore } from '../store.js';
import { tx } from '../texts.js';

type BrowseState = { status: 'loading' | 'error' } | { status: 'ready'; items: ConnectorChatDefault[] };

export function ConnectorChatDefaults({ kind, label, connected }: { kind: ConnectorKind; label: string; connected: boolean }) {
  const saved = useStore((s) => s.settings?.connectorChatDefaults);
  const defaults = saved?.filter((item) => item.origin === kind) ?? [];
  if (!connected && defaults.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2 pb-2 pl-12" data-connector-chat-defaults>
      {connected && <BrowseResources kind={kind} label={label} defaults={defaults} />}
      {defaults.length > 0 && (
        <details className="min-w-0 fade-in">
          <summary className="min-h-(--q-row-dense) cursor-pointer content-center text-xs font-medium text-ink-soft">Saved for new chats ({defaults.length})</summary>
          <ul className="flex flex-col gap-2 pt-2">
            {defaults.map((item) => <SavedSnapshot key={item.id} item={item} />)}
          </ul>
        </details>
      )}
    </div>
  );
}

function BrowseResources({ kind, label, defaults }: { kind: ConnectorKind; label: string; defaults: ConnectorChatDefault[] }) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<BrowseState>();
  const [selected, setSelected] = useState<ConnectorChatDefault>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setData({ status: 'loading' });
    try {
      // Do not pass a query or chat text. In particular Slack returns channels,
      // not raw message search results, when no query is supplied.
      const resources = await window.nekko.fetchConnector(kind);
      const items = new Map<string, ConnectorChatDefault>();
      for (const resource of resources) {
        const snapshot = snapshotOf(kind, resource);
        if (snapshot && !items.has(snapshot.id)) items.set(snapshot.id, snapshot);
      }
      setData({ status: 'ready', items: [...items.values()] });
    } catch {
      setData({ status: 'error' });
    }
  };
  const toggle = () => {
    setOpen(!open);
    if (!open && !data) void load();
  };
  const add = async (item: ConnectorChatDefault) => {
    setSaving(true);
    setError('');
    try {
      await saveConnectorChatDefaults((current) => addSnapshot(current, item));
      setSelected(undefined);
      useStore.getState().pushToast('success', 'Snapshot saved for new chats.');
    } catch {
      setError('Could not save this snapshot. Try again.');
    } finally {
      setSaving(false);
    }
  };
  const alreadySaved = selected && defaults.some((item) => sameSnapshot(item, selected));
  const atLimit = defaults.length >= CONNECTOR_DEFAULT_LIMIT;
  return (
    <div className="min-w-0">
      <button type="button" className="btn btn-ghost text-xs" aria-expanded={open} aria-controls={panelId} onClick={toggle}>
        {tx('Browse resources')}
      </button>
      <div id={panelId} hidden={!open}>
        {open && <div className="flex min-w-0 flex-col gap-2 pt-2 fade-in">
          {data?.status === 'loading' && <p role="status" className="text-xs text-ink-faint">Loading {label} resources…</p>}
          {data?.status === 'error' && <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-xs text-(--danger-text)">Could not load {label} resources.</p>
            <button type="button" className="btn btn-ghost text-xs" onClick={() => void load()}>Try again</button>
          </div>}
          {data?.status === 'ready' && (data.items.length === 0
            ? <p className="text-xs text-ink-faint">No resources returned.</p>
            : <>
              <label className="flex min-w-0 flex-col gap-1 text-xs text-ink-soft">
                Select a resource
                <select className="quiet-field w-full min-w-0" value={selected?.id ?? ''} disabled={saving} onChange={(event) => {
                  setSelected(data.items.find((item) => item.id === event.target.value));
                  setError('');
                }}>
                  <option value="">Choose a resource</option>
                  {data.items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>
              {selected && <div className="flex min-w-0 flex-col gap-2 fade-in">
                <SnapshotText item={selected} />
                <details className="text-xs text-ink-faint">
                  <summary className="cursor-pointer font-medium text-ink-soft">What will be saved?</summary>
                  <p className="mt-2">The app saves the source ({label}), resource ID, title, and only the text shown above, not your connection credentials. New chats get this copy once, without a live refresh. This does not send chat messages to {label}. Remove it under Saved for new chats to stop adding it to future chats.</p>
                </details>
                {alreadySaved ? <p className="text-xs text-ink-faint">Already saved. Remove the saved copy to replace it.</p>
                  : atLimit ? <p className="text-xs text-ink-faint">Five saved for {label}. Remove one to make room.</p>
                  : <button type="button" className="btn btn-primary w-fit text-xs" disabled={saving} onClick={() => void add(selected)}>
                    {saving ? 'Saving…' : 'Add to every new chat'}
                  </button>}
                {error && <p role="alert" className="text-xs text-(--danger-text)">{error}</p>}
              </div>}
            </>)}
        </div>}
      </div>
    </div>
  );
}

function SnapshotText({ item }: { item: ConnectorChatDefault }) {
  return <p className="whitespace-pre-wrap text-xs text-ink-faint [overflow-wrap:anywhere]">{item.body}</p>;
}

function SavedSnapshot({ item }: { item: ConnectorChatDefault }) {
  const [removing, setRemoving] = useState(false);
  const remove = async () => {
    setRemoving(true);
    const { pushToast } = useStore.getState();
    try {
      await saveConnectorChatDefaults((current) => current.filter((entry) => !sameSnapshot(entry, item)));
      pushToast('success', 'Removed from new chats.', {
        action: { label: 'Undo', run: () => {
          void saveConnectorChatDefaults((current) => addSnapshot(current, item))
            .catch(() => pushToast('error', 'Could not restore this snapshot.'));
        } },
      });
    } catch {
      setRemoving(false);
      pushToast('error', 'Could not remove this snapshot. Try again.');
    }
  };
  return (
    <li className="flex min-w-0 items-start gap-2 fade-in">
      <details className="min-w-0 flex-1 pt-1">
        <summary className="cursor-pointer text-xs [overflow-wrap:anywhere]">{item.label}</summary>
        <div className="pt-2"><SnapshotText item={item} /></div>
      </details>
      <button type="button" className="btn btn-ghost shrink-0 text-xs text-(--danger-text)" aria-label={`Remove ${item.label}`} disabled={removing} onClick={() => void remove()}>
        Remove
      </button>
    </li>
  );
}
