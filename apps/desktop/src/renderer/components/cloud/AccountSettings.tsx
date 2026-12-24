import React, { useCallback, useEffect, useState } from 'react';
import type { CloudStatus } from '@nekko-agent/shared';
import { cloudError } from '@nekko-agent/shared';
import { SettingsSection, SettingRow } from '../SettingsSection.js';
import { Toggle } from '../primitives/Toggle.js';
import { DeleteAccountDialog } from './DeleteAccountDialog.js';
import { GfDownloadIcon, GfRefreshIcon, LogOutIcon } from '../../gentleface-icons.js';
import { cloudApi } from '../../cloudApiHelper.js';
import { tx, useTexts } from '../../texts.js';

export interface AccountProfile {
  displayName: string | null;
  marketing: boolean;
  productUpdates: boolean;
  closing: { deleteAt: string } | null;
  /** When the account was made; absent from older services. */
  createdAt?: string;
}

interface AccountSession {
  id: string;
  label: string | null;
  purpose: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  isCurrent: boolean;
  hasSyncDevice: boolean;
}

/*
 * The Privacy and data panel of Settings > Account: who you are to Nekko Cloud,
 * email, your data, signed-in devices, and closing the account.
 * AccountPage draws the panel and owns signing in.
 */

export function AccountOverviewSection({ status, busy, setBusy, setStatus, setError, onProfile }: {
  status: CloudStatus; busy: string;
  setBusy: (s: string) => void;
  setStatus: (s: CloudStatus) => void;
  setError: (e: string) => void;
  onProfile?: (p: AccountProfile) => void;
}) {
  const account = status.account;
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [nameEditing, setNameEditing] = useState(false);
  const [nameValue, setNameValue] = useState('');
  const [nameSaving, setNameSaving] = useState(false);

  useEffect(() => {
    let live = true;
    cloudApi<AccountProfile>('GET', '/v1/account/profile')
      .then((p) => { if (live) { setProfile(p); setNameValue(p.displayName ?? ''); } })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const saveName = async () => {
    setNameSaving(true);
    try {
      const updated = await cloudApi<AccountProfile>('PUT', '/v1/account/profile', {
        displayName: nameValue.trim() || null,
      });
      // An update answers without the join date; keep the one already read.
      const next = { ...profile, ...updated };
      setProfile(next);
      onProfile?.(next);
      setNameEditing(false);
    } catch (e) {
      setError(cloudError(e));
    } finally {
      setNameSaving(false);
    }
  };

  const devCount = status.sync.devices.filter((d) => !d.revoked).length;

  return (
    <SettingsSection bare id="account-overview" title={tx('Account')} data-testid="account-overview">
      <SettingRow
        title={tx('Display name')}
        detail={nameEditing ? undefined : (profile?.displayName || <span className="text-ink-faint">{tx('Not set')}</span>)}
        control={
          nameEditing ? (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void saveName(); }}>
              <input
                className="quiet-field w-40 py-1 text-sm"
                value={nameValue}
                onChange={(e) => setNameValue(e.target.value)}
                autoFocus
                data-testid="account-name-input"
              />
              <button type="submit" className="btn btn-primary py-1! text-xs!" disabled={nameSaving} data-testid="account-name-save">
                {nameSaving ? tx('Saving…') : tx('Save')}
              </button>
              <button type="button" className="btn btn-ghost py-1! text-xs!" onClick={() => { setNameEditing(false); setNameValue(profile?.displayName ?? ''); }}>
                {tx('Cancel')}
              </button>
            </form>
          ) : (
            <button className="btn btn-ghost py-1! text-xs!" onClick={() => setNameEditing(true)} data-testid="account-name-edit">{tx('Edit')}</button>
          )
        }
      />
      <SettingRow
        title={tx('Email')}
        detail={account?.email}
      />
      <SettingRow
        title={tx('Devices')}
        detail={devCount === 1 ? tx('1 device signed in') : tx('{n} devices signed in', { n: devCount })}
      />
      <div className="flex items-center justify-end gap-2 py-(--q-inline)">
        <button
          className="btn btn-ghost py-1! text-xs!"
          disabled={!!busy}
          onClick={() => void (async () => {
            setBusy('out');
            try { setStatus(await window.nekko.cloudSignOut()); } catch (e) { setError(cloudError(e)); } finally { setBusy(''); }
          })()}
          data-testid="account-sign-out"
        >
          <LogOutIcon className="mr-1 h-3.5 w-3.5" />{tx('Sign out')}
        </button>
      </div>
    </SettingsSection>
  );
}

export function AccountDataSection() {
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [sessions, setSessions] = useState<AccountSession[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [savingConsent, setSavingConsent] = useState(false);

  useEffect(() => {
    let live = true;
    cloudApi<AccountProfile>('GET', '/v1/account/profile').then((p) => { if (live) setProfile(p); }).catch(() => {});
    return () => { live = false; };
  }, []);

  const loadSessions = useCallback(async () => {
    setSessionsLoaded(false);
    try {
      const r = await cloudApi<{ sessions: AccountSession[] }>('GET', '/v1/account/sessions');
      setSessions(r.sessions);
    } catch { /* silently fail */ } finally {
      setSessionsLoaded(true);
    }
  }, []);

  const revokeSession = async (id: string) => {
    setSessions((ss) => ss.filter((s) => s.id !== id));
    try {
      await cloudApi('DELETE', `/v1/account/sessions/${id}`);
    } catch { /* session may already be gone */ }
  };

  const revokeOthers = async () => {
    if (!window.confirm('Sign out every other device? They can sign back in with the same account.')) return;
    try {
      await cloudApi('POST', '/v1/account/sessions/revoke-others');
      await loadSessions();
    } catch (e) { setExportError(cloudError(e)); }
  };

  const saveConsent = async (patch: Partial<{ marketing: boolean; productUpdates: boolean }>) => {
    if (!profile) return;
    setSavingConsent(true);
    try {
      const updated = await cloudApi<AccountProfile>('PUT', '/v1/account/profile', patch);
      setProfile(updated);
    } catch { /* silently: preference is not critical */ } finally {
      setSavingConsent(false);
    }
  };

  const downloadExport = async () => {
    setExporting(true);
    setExportError('');
    try {
      const data = await cloudApi<unknown>('GET', '/v1/account/export');
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nekko-account-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setExportError(cloudError(e)); } finally {
      setExporting(false);
    }
  };

  const others = sessions.filter((s) => !s.isCurrent);

  return (
    <>
      <SettingsSection id="account-preferences" title={tx('Email preferences')} data-testid="account-preferences">
        {profile && (
          <>
            <SettingRow
              title={tx('Product updates')}
              detail="Release notes and feature announcements."
              control={
                <Toggle
                  label={tx('Product updates emails')}
                  value={profile.productUpdates}
                  disabled={savingConsent}
                  onChange={(v) => void saveConsent({ productUpdates: v })}
                  data-testid="consent-product-updates"
                />
              }
            />
            <SettingRow
              title={tx('Tips and offers')}
              detail="Occasional tips and special offers. Unsubscribing never affects your plan."
              control={
                <Toggle
                  label={tx('Tips and offers emails')}
                  value={profile.marketing}
                  disabled={savingConsent}
                  onChange={(v) => void saveConsent({ marketing: v })}
                  data-testid="consent-marketing"
                />
              }
            />
          </>
        )}
      </SettingsSection>

      <SettingsSection id="account-data" title={tx('Your data')} data-testid="account-data">
        <SettingRow
          title={tx('Download your data')}
          detail={tx('A copy of everything this account holds: profile, chats, settings, memberships.')}
          control={
            <button
              className="btn btn-ghost py-1! text-xs!"
              disabled={exporting}
              onClick={() => void downloadExport()}
              data-testid="account-export"
            >
              <GfDownloadIcon className="mr-1 h-3.5 w-3.5" />
              {exporting ? tx('Preparing…') : tx('Download')}
            </button>
          }
        />
        {exportError && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{exportError}</p>}
        <SettingRow
          title={tx('Signed-in devices')}
          detail={sessionsLoaded ? (sessions.length === 1 ? tx('1 device with access') : tx('{n} devices with access', { n: sessions.length })) : tx('Load the list to see them')}
          control={
            <button className="btn btn-ghost py-1! text-xs!" onClick={() => void loadSessions()} data-testid="account-load-sessions">
              <GfRefreshIcon className="mr-1 h-3.5 w-3.5" />{tx('Load|fetch a list')}
            </button>
          }
        />
        {sessionsLoaded && sessions.length > 0 && (
          <div className="mt-(--q-tight) space-y-1" data-testid="account-sessions">
            {sessions.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-3 py-1">
                <div className="min-w-0">
                  <span className="block truncate text-sm">{s.label ?? tx('Unnamed device')}{s.isCurrent && <span className="ml-1.5 text-xs text-ink-faint">{tx('(this device)')}</span>}</span>
                  {s.lastUsedAt && <span className="text-xs text-ink-faint">{tx('Last used {date}', { date: new Date(s.lastUsedAt).toLocaleDateString() })}</span>}
                </div>
                {!s.isCurrent && (
                  <button className="btn btn-ghost shrink-0 py-1! text-xs!" onClick={() => void revokeSession(s.id)} data-testid={`account-session-revoke-${s.id}`}>
                    {tx('Sign out')}
                  </button>
                )}
              </div>
            ))}
            {others.length > 0 && (
              <div className="flex justify-end"><button className="btn btn-quiet-danger" onClick={() => void revokeOthers()} data-testid="account-revoke-others">
                {tx('Sign out all other devices')}
              </button></div>
            )}
          </div>
        )}
      </SettingsSection>
    </>
  );
}

export function AccountCloseSection({ status, busy, setBusy, setStatus }: {
  status: CloudStatus; busy: string;
  setBusy: (s: string) => void;
  setStatus: (s: CloudStatus) => void;
}) {
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [closeError, setCloseError] = useState('');
  const [deleteAt, setDeleteAt] = useState<string | null>(null);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);

  useEffect(() => {
    let live = true;
    cloudApi<AccountProfile>('GET', '/v1/account/profile').then((p) => { if (live) { setProfile(p); setDeleteAt(p.closing?.deleteAt ?? null); } }).catch(() => {});
    return () => { live = false; };
  }, []);

  const handleClose = async () => {
    if (!window.confirm(
      'Close your account? Billing stops immediately. Your data is kept for 14 days so you can reopen it. After that, everything is deleted. Download your data first if you want a copy.',
    )) return;
    setBusy('close');
    setCloseError('');
    try {
      const r = await cloudApi<{ deleteAt: string }>('POST', '/v1/account/closure');
      setDeleteAt(r.deleteAt);
      setStatus(await window.nekko.cloudSignOut());
    } catch (e) { setCloseError(cloudError(e)); } finally { setBusy(''); }
  };

  const handleReopen = async () => {
    setBusy('reopen');
    setCloseError('');
    try {
      await cloudApi('POST', '/v1/account/closure/cancel');
      setDeleteAt(null);
      setStatus(await window.nekko.cloudRefresh());
    } catch (e) { setCloseError(cloudError(e)); } finally { setBusy(''); }
  };

  const handleDeleted = (s: CloudStatus) => {
    setStatus(s);
    setShowDeleteDialog(false);
  };

  if (deleteAt) {
    const date = new Date(deleteAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
    return (
      <SettingsSection id="account-closing" title={tx('Account scheduled for deletion')} data-testid="account-closing">
        <p className="mt-(--q-tight) text-sm text-ink-soft">
          Your account and all its data will be permanently deleted on <strong className="text-ink">{date}</strong>.
          Sign back in before that date to reopen it.
        </p>
        <div className="mt-(--q-inline) flex flex-wrap gap-2">
          <button className="btn btn-primary" disabled={!!busy} onClick={() => void handleReopen()} data-testid="account-reopen">
            {busy === 'reopen' ? tx('Reopening…') : tx('Reopen account')}
          </button>
        </div>
        {closeError && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{closeError}</p>}
      </SettingsSection>
    );
  }

  return (
    <SettingsSection id="account-danger" title={tx('Leaving')} data-testid="account-danger">
      <ul className="-mx-2 mt-(--q-inline)">
        <li className="quiet-row min-h-(--q-row) justify-between gap-3 px-2!" data-quiet-row>
          <div className="min-w-0 text-sm">
            <div className="font-medium text-ink">{tx('Close account')}</div>
            <div className="mt-(--q-tight) text-xs text-ink-faint">
              Stops billing. Your data is kept for 14 days so you can reopen it. After that, it is permanently deleted.
            </div>
          </div>
          <button
            className="btn btn-quiet-danger shrink-0"
            disabled={!!busy}
            onClick={() => void handleClose()}
            data-testid="account-close"
          >
            {tx('Close account')}
          </button>
        </li>
        <li className="quiet-row min-h-(--q-row) justify-between gap-3 px-2!" data-quiet-row>
          <div className="min-w-0 text-sm">
            <div className="font-medium text-ink">{tx('Delete account now')}</div>
            <div className="mt-(--q-tight) text-xs text-ink-faint">
              Immediately and permanently deletes everything. This cannot be undone.
            </div>
          </div>
          <button
            className="btn btn-quiet-danger shrink-0"
            disabled={!!busy}
            onClick={() => setShowDeleteDialog(true)}
            data-testid="account-delete-now"
          >
            {tx('Delete account')}
          </button>
        </li>
      </ul>
      {closeError && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{closeError}</p>}
      {showDeleteDialog && (
        <DeleteAccountDialog
          email={status.account?.email ?? ''}
          onClose={() => setShowDeleteDialog(false)}
          onDeleted={handleDeleted}
        />
      )}
    </SettingsSection>
  );
}
