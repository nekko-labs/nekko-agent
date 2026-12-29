import React, { useEffect, useRef, useState } from 'react';
import type { ConnectorAccount } from '@nekko-agent/shared';
import { Row, Toggle } from './primitives/index.js';

/** What the switch says it does, and what it does not. Shown once, under the row. */
export const COMPOSE_ON_WORDS =
  "Automations can save drafts here, and send one only after a step asks you first. It can't read, move or delete your mail, and chats never use it.";
export const COMPOSE_TURNED_OFF_WORDS =
  "Off. Nekko stopped using it. Google still lists the permission until you remove it at myaccount.google.com/permissions.";

type Phase = 'idle' | 'waiting' | 'failed';

/**
 * Gmail's "Save drafts and send email": a switch of its own under the Gmail row, apart from reading.
 * Turning it on for the first time signs in for just that permission on this account, in the browser;
 * turning it off stops Nekko using it at once, though Google keeps the grant.
 */
export function ComposeRow({ account, onUpdated, reload }: {
  account: ConnectorAccount;
  onUpdated: (accounts: ConnectorAccount[]) => void;
  reload: () => Promise<ConnectorAccount[]>;
}) {
  const gmail = account.products.gmail;
  const [phase, setPhase] = useState<Phase>('idle');
  const [note, setNote] = useState('');
  const session = useRef<string | null>(null);
  const alive = useRef(true);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useEffect(() => {
    alive.current = true;
    const off = window.nekko.onConnectorAccountStatus((s) => {
      if (s.sessionId !== session.current || s.state === 'pending') return;
      session.current = null;
      if (s.state === 'success') {
        void reloadRef.current().then((list) => {
          if (!alive.current) return;
          const now = list.find((a) => a.id === account.id)?.products.gmail;
          setPhase(now?.compose ? 'idle' : 'failed');
          setNote(now?.compose ? '' : "Google didn't allow it. Gmail stays read-only.");
        });
      } else {
        setPhase(s.state === 'cancelled' ? 'idle' : 'failed');
        setNote(s.state === 'cancelled' ? '' : s.message ?? 'The sign-in did not finish.');
      }
    });
    return () => {
      alive.current = false;
      off();
      if (session.current) void window.nekko.cancelConnectorAccount(session.current).catch(() => {});
    };
  }, [account.id]);

  if (!gmail?.on || gmail.missing) return null;
  const on = Boolean(gmail.compose) && Boolean(gmail.composeGranted);

  const change = async (next: boolean) => {
    setNote('');
    if (next && !gmail.composeGranted) {
      setPhase('waiting');
      try {
        const s = await window.nekko.beginConnectorAccount('google', [], { accountId: account.id, loginHint: account.account, access: 'compose' });
        session.current = s.sessionId;
        await window.nekko.openPath(s.authUrl).catch(() => {});
      } catch (e) {
        setPhase('failed');
        setNote((e as Error).message || 'Could not start the sign-in.');
      }
      return;
    }
    try {
      onUpdated(await window.nekko.updateConnectorAccount(account.id, { products: { gmail: { compose: next } } }));
      setNote(next ? '' : COMPOSE_TURNED_OFF_WORDS);
    } catch (e) {
      setNote((e as Error).message || 'Could not save that.');
    }
  };

  const cancel = () => {
    const id = session.current;
    session.current = null;
    setPhase('idle');
    if (id) void window.nekko.cancelConnectorAccount(id).catch(() => {});
  };

  const detail = phase === 'waiting' ? 'Finish in your browser'
    : on ? 'On' : gmail.composeMissing === 'declined' ? "Google didn't allow it. Gmail stays read-only." : 'Off. Nekko can only read this mailbox.';
  // The longer words wrap under the row instead of being cut off beside it.
  const more = phase === 'waiting' ? 'Google will ask about this one permission.' : note || (on ? COMPOSE_ON_WORDS : '');

  return (
    <div data-compose-row>
      <Row
        stacked
        title="Save drafts and send email"
        detail={detail}
        trailing={(
          <span className="flex items-center gap-2 pr-2">
            {phase === 'waiting' && <button className="btn btn-ghost text-xs" onClick={cancel}>Cancel</button>}
            <Toggle value={on || phase === 'waiting'} disabled={phase === 'waiting'} onChange={(v) => void change(v)} label={`Save drafts and send email from ${account.account}`} />
          </span>
        )}
      />
      {more && <p className="px-3 pb-2 text-xs text-ink-faint">{more}</p>}
    </div>
  );
}
