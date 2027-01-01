import React, { useCallback, useEffect, useRef, useState } from 'react';
import { type CloudStatus, type SyncDevice, type SyncKind, cloudError } from '@nekko-agent/shared';
import { Toggle } from '../primitives/Toggle.js';
import { BannerCat } from '../look/BannerCat.js';
import { SettingRow, SettingsSection } from '../SettingsSection.js';
import { RecoveryKeyPage } from './RecoveryKeyPage.js';
import { SettingsSubPage } from '../SettingsPanel.js';
import { SyncVisual } from './SyncVisual.js';
import { useDevicePoll } from './devicePoll.js';
import '../account/account.css';
import '../look/look.css';
import './cloud.css';
import { tx, useTexts } from '../../texts.js';

/**
 * The Sync panel of Settings > Account: encrypted sync, its devices and the recovery key.
 */
export function SyncSettings() {
  useTexts();
  const [status, setStatus] = useState<CloudStatus | null>(null);
  // A new key, only in memory and only until it is confirmed: nothing else here can show it again.
  const [newKey, setNewKey] = useState<string | null>(null);
  const [recovery, setRecovery] = useState(false);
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
      if (r.recoveryKey) { setNewKey(r.recoveryKey); setRecovery(true); }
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
  const signedOut = !!status && !signedIn;
  useEffect(() => { if (signedOut) { setNewKey(null); setRecovery(false); } }, [signedOut]);
  const synced = !!status && ['idle', 'syncing', 'paused', 'error'].includes(phase);
  const problem = error || status?.sync.error;

  // Only a computer that holds the keys can approve, so only it watches for a device asking to join.
  const shownRef = useRef<HTMLDivElement>(null);
  useDevicePoll(synced, shownRef, setStatus);

  // Signed out, the Account page shows what Sync is for instead.
  if (!signedIn) return null;

  return (
    <>
      {recovery && (
        <SettingsSubPage title={tx('Recovery key')} from={tx('Sync')} onBack={() => setRecovery(false)}>
          <RecoveryKeyPage recoveryKey={newKey} confirmed={status.sync.recoveryConfirmed} email={status.account?.email ?? ''} onConfirmed={() => setNewKey(null)} onLater={() => setRecovery(false)} />
        </SettingsSubPage>
      )}
      <div hidden={recovery}>
      {/* Everything below needs an account: it appears once you sign in. */}
      {signedIn && (
        <SettingsSection bare id="sync" title={tx('Sync')} aria-label={tx('Sync')} data-testid="sync-settings">
          <SyncBanner status={status} />
          <SyncVisual phase={phase} devices={status.sync.devices.filter((d) => !d.revoked && (d.trusted || d.thisDevice))} />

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
                  <button className="btn btn-ghost shrink-0 py-1! text-xs!" onClick={() => setRecovery(true)} data-testid="recovery-open">{newKey ? tx('Save it') : tx('Confirm it')}</button>
                </div>
              )}
              <div className="sync-row" ref={shownRef}>
                <div className="text-sm">
                  <div className="font-medium text-ink">{tx('Sync this computer')}</div>
                  {tooLarge(status) && <div className="mt-(--q-tight) text-xs text-ink-faint">{tooLarge(status)}</div>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button className="btn btn-ghost py-1! text-xs!" disabled={phase === 'syncing' || !status.sync.enabled} onClick={() => void act('now', () => window.nekko.syncNow())} data-testid="sync-now">{tx('Sync now')}</button>
                  <Toggle label={tx('Sync this computer')} value={status.sync.enabled} onChange={(on) => void act('enable', () => window.nekko.syncSetEnabled(on))} />
                </div>
              </div>
              {status.sync.recoveryConfirmed && (
                <div className="sync-row">
                  <div className="text-sm"><div className="font-medium text-ink">{tx('Recovery key')}</div><div className="mt-(--q-tight) text-xs text-ink-faint">{tx('Saved. The way back if you lose every device.')}</div></div>
                  <button className="btn shrink-0" onClick={() => setRecovery(true)} data-testid="recovery-open">{tx('Check my key')}</button>
                </div>
              )}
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

      {synced && (
        <div id="sync-danger" className="mt-(--q-group) flex justify-end" data-testid="sync-danger-zone">
          <button className="btn btn-quiet-danger" disabled={!!busy}
            onClick={() => { if (window.confirm('Delete every synced chat, key and device from Nekko Cloud? Chats on your devices stay. This can\'t be undone.')) void act('delete', () => window.nekko.syncDeleteAll()); }}>
            {tx('Delete everything synced')}
          </button>
        </div>
      )}

      </div>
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
              <p className="text-sm text-ink-soft">On a device that already syncs, open <strong>Settings → Account → Sync</strong>, choose <strong>Approve</strong> next to <strong>{status.sync.devices.find((d) => d.thisDevice)?.label ?? 'this device'}</strong>, and enter this code:</p>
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
    <div className="sync-row mt-(--q-group) flex-col items-stretch!" data-testid="sync-kinds">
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
      <p className="mt-(--q-inline) text-xs text-ink-soft" data-sync-settings-note>{tx('Your settings and your look are the same on every computer that syncs.')}</p>
    </div>
  );
}

function Devices({ devices, pending, busy, act }: { devices: SyncDevice[]; pending: SyncDevice[]; busy: boolean; act: (label: string, work: () => Promise<unknown>) => Promise<void> }) {
  const live = devices.filter((d) => !d.revoked);
  if (!live.length) return null;
  return (
    <div className="sync-row mt-(--q-group) flex-col items-stretch!">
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
              <button className="btn btn-quiet-danger" disabled={busy}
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

const CATS = 3;

/** How sync is, with a cat for each device. */
export function SyncBanner({ status }: { status: CloudStatus }) {
  const { phase, devices, chats, usage } = status.sync;
  const on = devices.filter((d) => !d.revoked && d.trusted).length;
  const resting = ['off', 'paused', 'needs-plan', 'signed-out'].includes(phase);
  const waiting = phase === 'needs-join' || phase === 'awaiting-approval' || phase === 'error';
  const synced = ['idle', 'syncing', 'paused', 'error'].includes(phase);
  const stats = synced ? [
    { value: on.toLocaleString(), label: on === 1 ? tx('device') : tx('devices') },
    { value: chats.toLocaleString(), label: chats === 1 ? tx('chat') : tx('chats') },
    ...(usage ? [{ value: bytes(usage.bytes), label: tx('of {total}', { total: bytes(usage.limit) }) }] : []),
  ] : [];
  return (
    <div className="member-card sync-banner" data-plan="sync" data-resting={resting || undefined}>
      {Array.from({ length: CATS }, (_, i) => i >= CATS - Math.min(CATS, Math.max(1, on)) ? <BannerCat key={i} className="sync-cat" eyes={resting ? 'shut' : waiting ? 'open' : 'happy'} /> : <svg key={i} className="sync-cat" aria-hidden="true" />)}
      <div className="member-plan">{tx('Your chats on every device.')}</div>
      <div className="member-name" data-testid="sync-phase">{phaseWords(status)}</div>
      {synced && <div className="member-line">{syncLine(status)}</div>}
      <div className="member-foot"><dl>{stats.map((s) => <div key={s.label}><dt>{s.label}</dt><dd>{s.value}</dd></div>)}</dl></div>
    </div>
  );
}

function phaseWords(status: CloudStatus): string {
  const { phase, progress } = status.sync;
  return ({
    'signed-out': tx('Signed out'),
    'needs-plan': tx('Not included'),
    off: tx('Off'),
    'needs-join': tx('Add this computer'),
    'awaiting-approval': tx('Waiting for approval'),
    syncing: progress ? tx('Syncing {done}/{total}', { done: progress.done, total: progress.total }) : tx('Syncing'),
    idle: tx('Up to date'),
    paused: tx('Paused'),
    error: tx('Needs attention'),
  } as const)[phase];
}

function syncLine(s: CloudStatus) {
  if (s.sync.phase === 'syncing') return tx('Syncing…');
  if (s.sync.phase === 'paused') return tx('Sync is paused on this computer');
  if (!s.sync.lastSyncAt) return tx('Not synced yet');
  return tx('Synced {ago}', { ago: ago(s.sync.lastSyncAt) });
}

function tooLarge(s: CloudStatus) {
  const n = s.sync.skipped.tooLarge ?? 0;
  return n ? tx('{n} over 16 MB, not synced', { n }) : '';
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
