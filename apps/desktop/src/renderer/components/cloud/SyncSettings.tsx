import React, { useCallback, useEffect, useRef, useState } from 'react';
import { type CloudStatus, type SyncDevice, type SyncKind, cloudError } from '@nekko-agent/shared';
import { Toggle } from '../primitives/Toggle.js';
import { StatusDot } from '../primitives/index.js';
import { SettingRow, SettingsSection } from '../SettingsSection.js';
import { RecoveryKeyDialog } from './RecoveryKeyDialog.js';
import { SyncVisual } from './SyncVisual.js';
import { useDevicePoll } from './devicePoll.js';
import './cloud.css';
import { tx, useTexts } from '../../texts.js';

/**
 * Settings > Sync: encrypted sync, fleet management and the recovery key.
 * Account details, Plan and billing, and the danger zone live in Settings > Account.
 */
export function SyncSettings({ fleet }: { fleet?: React.ReactNode } = {}) {
  useTexts();
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [recovery, setRecovery] = useState<{ key: string | null } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let live = true;
    window.nekko.cloudStatus().then((s) => { if (live) setStatus(s); }).catch((e) => setError(cloudError(e)));
    window.nekko.cloudRefresh().then((s) => { if (live) setStatus(s); }).catch(() => {});
    const off = window.nekko.onCloudStatus((s) => { if (live) setStatus(s); });
    return () => { live = false; off(); };
  }, []);

  const act = useCallback(async (label: string, work: () => Promise<CloudStatus | { status: CloudStatus } | unknown>) => {
    setError('');
    setBusy(label);
    try {
      const r = await work();
      if (r && typeof r === 'object' && 'sync' in r) setStatus(r as CloudStatus);
      else if (r && typeof r === 'object' && 'status' in r) setStatus((r as { status: CloudStatus }).status);
    } catch (e) {
      setError(cloudError(e));
      window.nekko.cloudStatus().then(setStatus).catch(() => {});
    } finally {
      setBusy('');
    }
  }, []);

  const turnOn = (auto = false) => act('on', async () => {
    try {
      const r = await window.nekko.syncTurnOn();
      if (r.recoveryKey) setRecovery({ key: r.recoveryKey });
      return r;
    } catch (e) {
      // Started by a sign-in, an account that already syncs elsewhere just shows how to add this computer.
      if (auto && String(e).includes('needs-join')) return window.nekko.cloudStatus();
      throw e;
    }
  });

  const phase = status?.sync.phase ?? 'signed-out';

  const others = status?.sync.devices.filter((d) => !d.thisDevice && !d.revoked).length ?? 0;
  const pending = status?.sync.devices.filter((d) => !d.trusted && !d.revoked && !d.thisDevice && d.askedToJoin) ?? [];

  const signedIn = !!status?.signedIn;
  const synced = !!status && ['idle', 'syncing', 'paused', 'error'].includes(phase);
  const problem = error || status?.sync.error;

  // Only a computer that holds the keys can approve, so only it watches for a device asking to join.
  const shownRef = useRef<HTMLDivElement>(null);
  useDevicePoll(synced, shownRef, setStatus);

  if (!signedIn) {
    return (
      <SettingsSection id="sync" title={tx('Sync')} data-testid="sync-settings">
        <p className="mt-(--q-inline) text-xs text-ink-soft">
          Sign in under <strong className="text-ink-soft">Account</strong> to enable encrypted sync across your computers and iPhone.
        </p>
      </SettingsSection>
    );
  }

  return (
    <>
      {/* Everything below needs an account: it appears once you sign in. */}
      {signedIn && (
        <SettingsSection id="sync" title={tx('Sync')} aria-label={tx('Sync')} data-testid="sync-settings"
          help={tx('Your chats on every device.')}
          meta={<PhasePill status={status} />}>
          <div className="sync-card-hero mt-(--q-inline)"><SyncVisual phase={phase} others={others} /></div>

          {phase === 'needs-plan' && (
            <div className="sync-row">
              <p className="text-sm text-ink-soft">Sync is part of Nekko Cloud Pro and Enterprise. Your chats stay on this computer until then.</p>
            </div>
          )}

          {phase === 'off' && (
            <div className="sync-row">
              <p className="text-sm text-ink-soft">Turn sync on to encrypt your chats on this computer and keep a copy only your devices can open. You'll get a recovery key to save.</p>
              <button className="btn btn-primary shrink-0" disabled={!!busy} onClick={() => void turnOn()} data-testid="sync-turn-on">{busy === 'on' ? tx('Setting up…') : tx('Turn on sync')}</button>
            </div>
          )}

          {(phase === 'needs-join' || phase === 'awaiting-approval') && status && (
            <JoinSetup status={status} busy={busy} act={act} />
          )}

          {status && synced && (
            <>
              {!status.sync.recoveryConfirmed && (
                <div className="sync-row mt-(--q-inline) rounded-xl px-4" style={{ background: 'var(--warning-soft)' }} role="status">
                  <p className="text-xs text-ink">You haven't confirmed your recovery key yet. Without it, losing every device means losing your synced chats.</p>
                  <button className="btn btn-ghost shrink-0 py-1! text-xs!" onClick={() => setRecovery({ key: null })}>{tx('Confirm it')}</button>
                </div>
              )}
              <div className="sync-row" ref={shownRef}>
                <div className="text-sm">
                  <div className="font-medium text-ink">{syncLine(status)}</div>
                  <div className="mt-(--q-tight) text-xs text-ink-faint">{detailLine(status)}</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button className="btn btn-ghost py-1! text-xs!" disabled={phase === 'syncing' || !status.sync.enabled} onClick={() => void act('now', () => window.nekko.syncNow())} data-testid="sync-now">{tx('Sync now')}</button>
                  <Toggle label={tx('Sync this computer')} value={status.sync.enabled} onChange={(on) => void act('enable', () => window.nekko.syncSetEnabled(on))} />
                </div>
              </div>
              <SyncKinds status={status} busy={!!busy} act={act} />
              <Devices devices={status.sync.devices} pending={pending} busy={!!busy} act={act} />
              {others === 0 && (
                <p className="mt-(--q-inline) text-xs text-info-text">
                  Add your iPhone or another computer too. A second device is the easiest way back in if this one is lost.
                </p>
              )}
              <div className="sync-row">
                <p className="text-xs text-ink-faint">Keys on this computer are kept in {status.keysStoredIn}. Key epoch {status.sync.keyEpoch ?? '–'}.</p>
              </div>
            </>
          )}
          {problem && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{problem}</p>}
        </SettingsSection>
      )}

      {fleet}

      {synced && (
        <SettingsSection id="sync-danger" title={tx('Sync data')} aria-label={tx('Sync danger zone')} data-testid="sync-danger-zone">
          <ul className="-mx-2 mt-(--q-inline)">
            <li className="quiet-row min-h-(--q-row) justify-between gap-3 px-2!" data-quiet-row>
              <div className="min-w-0 text-sm">
                <div className="font-medium text-ink">{tx('Delete everything synced')}</div>
                <div className="mt-(--q-tight) text-xs text-ink-faint">Every synced chat, key and device in Nekko Cloud. Chats on your devices stay.</div>
              </div>
              <button className="btn btn-ghost shrink-0 py-1! text-xs! text-danger-text!" disabled={!!busy}
                onClick={() => { if (window.confirm('Delete every synced chat, key and device from Nekko Cloud? Chats on your devices stay. This can\'t be undone.')) void act('delete', () => window.nekko.syncDeleteAll()); }}>
                {tx('Delete everything synced')}
              </button>
            </li>
          </ul>
        </SettingsSection>
      )}

      {recovery && <RecoveryKeyDialog recoveryKey={recovery.key} email={status?.account?.email ?? ''} onDone={() => setRecovery(null)} />}
    </>
  );
}

function JoinSetup({ status, busy, act }: { status: CloudStatus; busy: string; act: (label: string, work: () => Promise<unknown>) => Promise<void> }) {
  const [recovery, setRecovery] = useState(false);
  const [key, setKey] = useState('');
  const checking = busy === 'restore';
  const awaiting = status.sync.phase === 'awaiting-approval';
  return (
    <div className="sync-row flex-col items-stretch! gap-3" data-testid="sync-join-setup">
      <div>
        <h3 className="text-sm font-medium text-ink">{tx('Set up encrypted sync on this computer')}</h3>
        <p className="mt-(--q-tight) text-xs text-ink-faint">You’re signed in. You set up encryption on another device, so this computer needs the same key to sync your chats.</p>
      </div>
      {recovery ? (
        <form onSubmit={(e) => { e.preventDefault(); if (!busy && key.replace(/[\s-]/g, '').length >= 55) void act('restore', () => window.nekko.syncRestore(key)); }}>
          <label htmlFor="sync-restore-key" className="block text-sm font-medium">{tx('Recovery key')}</label>
          <textarea id="sync-restore-key" autoFocus className="quiet-field mt-(--q-tight) h-16 w-full resize-none font-mono text-xs" placeholder="XXXXX-XXXXX-…" value={key} onChange={(e) => setKey(e.target.value)} readOnly={checking} spellCheck={false} autoComplete="off" data-testid="sync-restore-key" />
          <div className="mt-(--q-inline) flex flex-wrap gap-2">
            <button className="btn btn-primary" type="submit" disabled={!!busy || key.replace(/[\s-]/g, '').length < 55} aria-busy={checking} data-testid="sync-restore">
              {checking && <span aria-hidden="true" className="mr-1.5 inline-block h-3 w-3 rounded-full border border-current border-r-transparent align-[-2px] motion-safe:animate-spin" />}
              {checking ? tx('Checking recovery key…') : tx('Unlock')}
            </button>
            <button className="btn btn-ghost" type="button" disabled={!!busy} onClick={() => { setKey(''); setRecovery(false); }} data-testid="sync-recovery-back">{tx('Back to device approval')}</button>
          </div>
          <span role="status" className="sr-only">{checking ? tx('Checking recovery key…') : ''}</span>
        </form>
      ) : (
        <>
          {awaiting ? (
            <div>
              <p className="text-sm text-ink-soft">On a device that already syncs, open <strong>Settings → Nekko Cloud</strong>, choose <strong>Approve</strong> next to <strong>{status.sync.devices.find((d) => d.thisDevice)?.label ?? 'this device'}</strong>, and enter this code:</p>
              <div className="fingerprint my-(--q-group)" data-testid="sync-join-code">{status.sync.joinCode ?? '…'}</div>
              <p className="text-xs text-ink-faint">Use the code only on a device you trust.</p>
            </div>
          ) : <p className="text-xs text-ink-faint">Approve this computer from one that already syncs, or use your recovery key if you can’t access it.</p>}
          <div className="flex flex-wrap gap-2">
            {awaiting ? (
              <button className="btn btn-primary" disabled={!!busy} onClick={() => void act('now', () => window.nekko.syncNow())}>{busy === 'now' ? tx('Checking…') : tx('Check approval')}</button>
            ) : (
              <button className="btn btn-primary" disabled={!!busy} onClick={() => void act('join', () => window.nekko.syncRequestJoin())} data-testid="sync-request-join">{busy === 'join' ? tx('Preparing code…') : tx('Approve from another device')}</button>
            )}
            <button className="btn btn-ghost" disabled={!!busy} onClick={() => setRecovery(true)} data-testid="sync-recovery-open">{tx('Use my recovery key')}</button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * What syncs on this computer, kind by kind (#3089). Library shows only when the
 * account has Library sync. A kind turned off keeps its records on this computer
 * both ways; back on, it brings in what changed elsewhere meanwhile.
 */
export function SyncKinds({ status, busy, act }: { status: CloudStatus; busy: boolean; act: (label: string, work: () => Promise<unknown>) => Promise<void> }) {
  const kinds = status.sync.kinds ?? { chats: true, library: true };
  const paused = !status.sync.enabled;
  const row = (kind: SyncKind, title: string, on: React.ReactNode, off: string) => (
    <SettingRow title={title} disabled={paused} data-sync-kind={kind}
      detail={paused ? tx('Paused while Sync this computer is off.') : kinds[kind] ? on : off}
      control={<Toggle label={tx('Sync {title}', { title })} value={kinds[kind] === true} disabled={paused || busy}
        onChange={(v) => void act(`kind-${kind}`, () => window.nekko.syncSetKind(kind, v))} />} />
  );
  return (
    <div className="sync-row flex-col items-stretch!" data-testid="sync-kinds">
      <div className="quiet-group-label">{tx('What syncs')}</div>
      {row('chats', tx('Chats'),
        <>Every chat except incognito ones. To keep one chat here, turn off <strong className="font-medium text-ink-soft">Sync</strong> beside the message box in that chat.</>,
        'Chats stay on this computer. Turn this back on to catch up.')}
      {status.account?.features?.libraryCloud && row('library', tx('Library'),
        'Files Library lists here, and read-only copies of your other computers’ files.',
        'Library files stay on this computer. Turn this back on to catch up.')}
      {typeof kinds.reusable === 'boolean' && row('reusable', tx('Saved prompts, modes and skills'),
        'With your Next up to-dos and notes. Installed and workspace skills stay here.',
        'These stay on this computer. Turn this back on to catch up.')}
      {typeof kinds.prefs === 'boolean' && row('prefs', tx('Your look'),
        'What shows, the theme, the side bar and where you moved things. A computer that joins keeps what it already set its own way.',
        'Your look stays on this computer. Turn this back on to follow your other computers again.')}
    </div>
  );
}

function Devices({ devices, pending, busy, act }: { devices: SyncDevice[]; pending: SyncDevice[]; busy: boolean; act: (label: string, work: () => Promise<unknown>) => Promise<void> }) {
  const live = devices.filter((d) => !d.revoked);
  if (!live.length) return null;
  return (
    <div className="sync-row flex-col items-stretch!">
      <div className="quiet-group-label">{tx('Devices')}</div>
      {pending.length > 0 && (
        <p className="mt-(--q-tight) text-xs text-ink-soft">A device is waiting to join. Approve it only if it's yours: type the code its screen shows.</p>
      )}
      <ul className="-mx-2 mt-(--q-inline)" data-testid="sync-devices">
        {live.filter((d) => d.trusted || d.thisDevice || d.askedToJoin).map((d) => (
          <li key={d.id} className="quiet-row min-h-(--q-row) flex-wrap justify-between gap-3 px-2!" data-quiet-row>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-ink">{d.label ?? tx('Device')}{d.thisDevice && <span className="ml-2 text-xs font-normal text-ink-faint">{tx('this computer')}</span>}</div>
              <div className="font-mono text-2xs tracking-wider text-ink-faint">{d.fingerprint}</div>
            </div>
            {!d.thisDevice && (d.trusted ? (
              <button className="btn btn-ghost quiet-row-action py-1! text-xs! text-danger-text!" disabled={busy}
                onClick={() => { if (window.confirm(`Remove ${d.label ?? 'this device'} from sync? It keeps what it already has but can't read anything synced from now on.`)) void act('revoke', () => window.nekko.syncRevoke(d.id)); }}>
                {tx('Remove')}
              </button>
            ) : (
              <ApproveWithCode device={d} busy={busy} act={act} />
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Approve a device by typing the join code it shows: a mistyped code, or a key swapped by anyone else, is refused. */
function ApproveWithCode({ device, busy, act }: { device: SyncDevice; busy: boolean; act: (label: string, work: () => Promise<unknown>) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const clean = code.replace(/[^0-9a-z]/gi, '');
  if (!open) {
    return (
      <button className="btn btn-primary py-1! text-xs!" disabled={busy} data-testid="sync-approve" onClick={() => setOpen(true)}>
        {tx('Approve')}
      </button>
    );
  }
  return (
    <form className="flex w-full items-center gap-2" data-testid="sync-approve-form"
      onSubmit={(e) => { e.preventDefault(); void act('approve', () => window.nekko.syncApprove(device.id, code)); }}>
      <input className="quiet-field min-w-0 flex-1 py-1.5 font-mono tracking-wider uppercase" autoFocus spellCheck={false} autoComplete="off"
        aria-label={tx('Join code shown on {device}', { device: device.label ?? tx('the new device') })} placeholder="XXXX-XXXX-XXXX-XXXX" maxLength={24}
        value={code} onChange={(e) => setCode(e.target.value)} data-testid="sync-approve-code" />
      <button type="submit" className="btn btn-primary py-1! text-xs!" disabled={busy || clean.length !== 16}>{tx('Approve')}</button>
      <button type="button" className="btn btn-ghost py-1! text-xs!" onClick={() => { setOpen(false); setCode(''); }}>{tx('Cancel')}</button>
    </form>
  );
}

function PhasePill({ status }: { status: CloudStatus | null }) {
  const phase = status?.sync.phase ?? 'signed-out';
  const [tone, text] = ({
    'signed-out': ['neutral', tx('Signed out')],
    'needs-plan': ['neutral', tx('Not included')],
    off: ['neutral', tx('Off')],
    'needs-join': ['warning', tx('Add this computer')],
    'awaiting-approval': ['warning', tx('Waiting for approval')],
    syncing: ['info', status?.sync.progress ? tx('Syncing {done}/{total}', { done: status.sync.progress.done, total: status.sync.progress.total }) : tx('Syncing')],
    idle: ['success', tx('Up to date')],
    paused: ['neutral', tx('Paused')],
    error: ['danger', tx('Needs attention')],
  } as const)[phase];
  // A dot and a word; the word takes the state's colour only when it needs you.
  const word = tone === 'warning' ? 'text-warning-text' : tone === 'danger' ? 'text-danger-text' : 'text-ink-soft';
  return <span className={`inline-flex items-center gap-1.5 ${word}`} data-testid="sync-phase"><StatusDot tone={tone} pulse={tone === 'info'} size={7} />{text}</span>;
}

function syncLine(s: CloudStatus) {
  if (s.sync.phase === 'syncing') return tx('Syncing…');
  if (s.sync.phase === 'paused') return tx('Sync is paused on this computer');
  if (!s.sync.lastSyncAt) return tx('Not synced yet');
  return tx('Synced {ago}', { ago: ago(s.sync.lastSyncAt) });
}

function detailLine(s: CloudStatus) {
  const parts = [s.sync.chats === 1 ? tx('1 chat') : tx('{n} chats', { n: s.sync.chats })];
  if (s.sync.usage) parts.push(tx('{used} of {limit} encrypted storage', { used: bytes(s.sync.usage.bytes), limit: bytes(s.sync.usage.limit) }));
  const tooLarge = s.sync.skipped.tooLarge ?? 0;
  if (tooLarge) parts.push(tx('{n} over 16 MB, not synced', { n: tooLarge }));
  return parts.join(' · ');
}

function ago(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 45) return tx('just now');
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? tx('1 min ago') : tx('{n} min ago', { n: m });
  const h = Math.round(m / 60);
  return h < 24 ? tx('{n} h ago', { n: h }) : new Date(ms).toLocaleDateString();
}

function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
