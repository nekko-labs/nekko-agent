import { useEffect, useState } from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { windowChrome } from '../chrome.js';
import type { ServiceStatus } from '../../engineChannels.js';
import { useUpdater } from './UpdateBanner.js';
import { StatusDot, Toggle } from './primitives/index.js';
import { SettingRow, SettingsSection } from './SettingsSection.js';
import { tx, useTexts } from '../texts.js';

export const phoneManagementPatch = (value: boolean): Partial<AppSettings> => ({ manageServiceFromPhone: value });

/** Local shell controls do not depend on the phone management permission. Updating is Updates' job, the panel above. */
export function ServiceManagement({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  useTexts();
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const updater = useUpdater();

  useEffect(() => {
    let disposed = false;
    if (windowChrome) void windowChrome.serviceControl('status').then(value => {
      if (!disposed) setStatus(value);
    }).catch(() => { if (!disposed) setError('Could not read service status.'); });
    return () => { disposed = true; };
  }, []);

  const restart = async () => {
    if (!windowChrome) return;
    setConfirming(false);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await windowChrome.serviceControl('restart');
      setStatus(result);
      setNotice(result.agentRunning ? 'Service restarted and running.' : 'Restart requested; service is not running. Check the supervisor.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not restart the service.'); }
    finally { setBusy(false); }
  };

  return <ServiceManagementView supported={Boolean(windowChrome)} status={status} version={updater.app?.version ?? null}
    confirming={confirming} busy={busy} error={error} notice={notice}
    manageFromPhone={settings.manageServiceFromPhone === true} onManageFromPhone={value => update(phoneManagementPatch(value))}
    onAsk={() => setConfirming(true)} onCancel={() => setConfirming(false)} onRestart={() => void restart()} />;
}

export function ServiceManagementView({ supported, status, version, confirming, busy, error, notice, manageFromPhone, onManageFromPhone, onAsk, onCancel, onRestart }: {
  supported: boolean; status: ServiceStatus | null; version: string | null; confirming: boolean; busy: boolean; error: string; notice: string;
  manageFromPhone: boolean; onManageFromPhone: (value: boolean) => void;
  onAsk: () => void; onCancel: () => void; onRestart: () => void;
}) {
  return (
    <SettingsSection title={tx('Nekko Agent service')} aria-label="Nekko Agent service" help={version ? `App version ${version}` : 'App version unavailable'}>
      {supported ? <>
        <p className="mt-(--q-inline) inline-flex items-center gap-1.5 text-sm text-ink-soft" role="status">
          {status && <StatusDot tone={status.agentRunning ? 'success' : 'neutral'} size={7} />}
          {status ? status.agentRunning ? 'Running' : 'Stopped' : 'Service status unavailable'}
        </p>
        {confirming ? <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
          <p className="text-xs">Restart Nekko Agent service? Running chats may be interrupted. Your computer will not restart.</p>
          <button className="btn btn-primary py-1 text-xs" onClick={onRestart} disabled={busy}>Confirm restart</button>
          <button className="btn btn-ghost py-1 text-xs" onClick={onCancel} disabled={busy}>Cancel</button>
        </div> : <div className="mt-(--q-inline)"><button className="btn btn-ghost py-1 text-xs" onClick={onAsk} disabled={busy}>
          {busy ? 'Restarting…' : 'Restart service'}
        </button></div>}
      </> : <p className="mt-(--q-inline) text-xs text-ink-faint">Service restart and desktop update installation are not supported from the Local Web UI. Manage the service with its supervisor or installation method.</p>}
      {notice && <p className="mt-(--q-inline) text-xs" role="status">{notice}</p>}
      {error && <p className="mt-(--q-inline) text-xs text-danger-text" role="alert">{error}</p>}
      <SettingRow
        className="mt-(--q-inline)"
        title="Manage service from phone"
        detail="Allow eligible paired phones to request service and update actions. Separate from permission to quit. Host capabilities and phone permissions still apply."
        control={<Toggle label="Manage service from phone" value={manageFromPhone} onChange={onManageFromPhone} />}
      />
    </SettingsSection>
  );
}
