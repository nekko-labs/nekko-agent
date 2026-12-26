import { useVisibleInterval } from '../visibleInterval.js';
import { useEffect, useState } from 'react';
import { CONNECTION_GROUPS, CONNECTIONS, connectionAllowed, withConnection } from '@nekko-agent/shared';
import type { AppSettings, ConnectionEvent, ConnectionInfo, ConnectionStatus, ConnectionsStatus } from '@nekko-agent/shared';
import { Toggle } from './primitives/Toggle.js';
import { SettingRow, SettingsSection } from './SettingsSection.js';
import { tx } from '../texts.js';

/** How often the counts refresh while Settings is open. */
const POLL_MS = 5000;

function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return tx('{n}s ago', { n: s });
  if (s < 3600) return tx('{n} min ago', { n: Math.round(s / 60) });
  if (s < 86_400) return tx('{n} h ago', { n: Math.round(s / 3600) });
  return tx('{n} d ago', { n: Math.round(s / 86_400) });
}

/** "3 min ago · 42 in 24 h · 2 failed", or why there is nothing yet. */
export function statusLine(st: ConnectionStatus | undefined, now: number): string {
  if (!st?.lastAt) return tx('No contact yet');
  const parts = [tx('Last {when}', { when: ago(st.lastAt, now) }), tx('{n} in 24 h', { n: st.count24h })];
  if (st.errors24h) parts.push(tx('{n} failed', { n: st.errors24h }));
  if (st.blocked24h) parts.push(tx('{n} blocked', { n: st.blocked24h }));
  return parts.join(' · ');
}

function eventText(e: ConnectionEvent): string {
  const where = [e.method, e.host ? `${e.host}${e.path ?? ''}` : e.path].filter(Boolean).join(' ');
  const outcome = e.kind === 'blocked' ? tx('blocked') : e.error ? e.error : e.status != null ? String(e.status) : e.kind;
  const extra = [e.ms != null ? `${e.ms} ms` : '', e.bytes != null ? `${e.bytes} B` : ''].filter(Boolean).join(' · ');
  return [where, outcome, extra].filter(Boolean).join('  ');
}

function EventLog({ id }: { id: string }) {
  const [events, setEvents] = useState<ConnectionEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  useVisibleInterval((live) => { void window.nekko.connectionsEvents(id, 200).then((e) => live() && setEvents(e), () => live() && setFailed(true)); }, POLL_MS, { immediate: true, deps: [id] });
  if (failed) return <p className="mt-(--q-inline) text-xs text-danger-text" role="status">{tx('Couldn’t read the log.')}</p>;
  if (!events) return <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Loading…')}</p>;
  if (!events.length) return <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Nothing logged yet.')}</p>;
  return (
    <ol className="mt-(--q-inline) max-h-56 overflow-auto rounded-lg p-2 font-mono text-2xs" style={{ background: 'var(--surface-2)' }} aria-label={tx('Connection log')}>
      {events.map((e, i) => (
        <li key={`${e.at}-${i}`} className={`flex gap-3 py-0.5 ${e.kind === 'blocked' || e.error || (e.status ?? 0) >= 400 ? 'text-danger-text' : ''}`}>
          <time className="shrink-0 text-ink-faint" dateTime={new Date(e.at).toISOString()}>{new Date(e.at).toLocaleTimeString()}</time>
          <span className="min-w-0 break-all">{eventText(e)}</span>
        </li>
      ))}
    </ol>
  );
}

function Row({ c, st, on, disabled, onChange, now }: {
  c: ConnectionInfo;
  st: ConnectionStatus | undefined;
  on: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  // The shared SettingRow, like All connections off below them, so every switch
  // sits centred on its row's text (#2397).
  return (
    <div data-connection={c.id}>
      <SettingRow
        disabled={disabled}
        title={<>{tx(c.label)}<span className="ml-2 text-xs font-normal text-ink-faint">{tx(c.where)}</span></>}
        detail={<>
          {tx(c.desc)}
          <span className="mt-(--q-tight) block text-2xs text-ink-faint">
            {statusLine(st, now)}
            <button className="ml-2 underline underline-offset-2 transition-colors duration-(--dur-fast) hover:text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? tx('Hide log') : tx('Show log')}</button>
          </span>
        </>}
        control={<Toggle label={tx(c.label)} value={on} disabled={disabled} onChange={onChange} />}
      />
      {open && <EventLog id={c.id} />}
    </div>
  );
}

/**
 * Settings > Safety > Connections (#1034): a switch per connection with its recent
 * activity, then All connections off at the bottom. The engine enforces both
 * switches (crates/nekko-net); this only saves `settings.connections`.
 */
export function ConnectionsSettings({ settings, update }: {
  settings: AppSettings;
  update: (patch: Partial<AppSettings>) => void;
}) {
  const [status, setStatus] = useState<ConnectionsStatus | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const conn = settings.connections;
  const allOff = conn?.allOff === true;

  useVisibleInterval((live) => { void window.nekko.connectionsStatus().then((s) => { if (live()) { setStatus(s); setNow(Date.now()); } }, () => {}); }, POLL_MS, { immediate: true });

  const byId = new Map((status?.connections ?? []).map((s) => [s.id, s]));
  const clear = async () => setStatus(await window.nekko.connectionsClear());

  return (
    <SettingsSection id="connections" title={tx('Connections')} help={tx('Everything Nekko Agent connects to besides this computer.')}>
      <details className="mt-(--q-tight) text-xs text-ink-faint">
        <summary className="w-fit cursor-pointer transition-colors duration-(--dur-fast) hover:text-ink">{tx('What is logged')}</summary>
        <p className="mt-(--q-tight)">
          Nekko Agent sends no usage or crash reports unless you turn them on in Account. The log keeps when each connection was used and where it went, never what was sent.
        </p>
      </details>
      {CONNECTION_GROUPS.map((g) => (
        <div key={g.id} className="mt-(--q-group)">
          <h3 className="quiet-group-label">{tx(g.label)}</h3>
          <p className="mt-(--q-tight) text-xs text-ink-faint">{tx(g.desc)}</p>
          {CONNECTIONS.filter((c) => c.group === g.id).map((c) => (
            <Row
              key={c.id}
              c={c}
              st={byId.get(c.id)}
              on={connectionAllowed(conn, c.id)}
              disabled={allOff}
              now={now}
              onChange={(v) => update({ connections: withConnection(conn, c.id, v) })}
            />
          ))}
        </div>
      ))}
      <div className="mt-(--q-group) flex flex-wrap items-center gap-2">
        <button className="btn btn-ghost py-1 text-xs" onClick={() => void clear()}>{tx('Clear connection logs')}</button>
        <span className="text-2xs text-ink-faint">{tx('Kept in logs/connections.log, at most about 6 MB.')}</span>
      </div>
      {/* The one switch that cuts everything: last, in danger words, below the switches it overrides. */}
      <SettingRow
        className="mt-(--q-group)"
        data-all-connections-off
        title={<span className="text-danger-text">{tx('All connections off')}</span>}
        detail={tx('Nothing reaches or leaves this computer over the network. Every chat runs Offline, so only local models on this computer answer.')}
        control={<Toggle label={tx('All connections off')} value={allOff} onChange={(v) => update({ connections: { ...conn, allOff: v } })} />}
      />
    </SettingsSection>
  );
}
