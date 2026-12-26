import { useEffect, useState } from 'react';
import { TELEMETRY_PROMISES, acceptTelemetryTerms, supportCode, telemetryChoice, telemetryTermsOutdated, type AppSettings } from '@nekko-agent/shared';
import { Toggle } from './primitives/Toggle.js';
import { SettingsSection } from './SettingsSection.js';
import { useCloudAccountEmail } from './cloud/useCloudAccountEmail.js';

/** Settings > Help out the Nekko Team: the opt-in usage and crash reports, with what they promise. */
export function UsageReportsSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const on = settings.telemetry?.enabled === true;
  const [configured, setConfigured] = useState(true);
  useEffect(() => {
    window.nekko.telemetryStatus().then((s) => setConfigured(s.configured), () => {});
  }, []);
  const code = on ? supportCode(settings.telemetry?.installId) : null;
  const signedIn = useCloudAccountEmail() !== '';
  const outdated = telemetryTermsOutdated(settings.telemetry);
  return (
    <SettingsSection
      id="usage-reports"
      title="Help improve Nekko Agent"
      help={<>Send usage and crash reports. Never your chats or files. Every send shows in Settings &gt; Safety &gt; Connections.</>}
      actions={<Toggle label="Send usage and crash reports" value={on} onChange={(v) => update({ telemetry: telemetryChoice(v) })} />}
    >
      {outdated && (
        <div className="mt-(--q-inline) rounded-lg border p-3 text-xs" style={{ borderColor: 'var(--line)' }} role="status" data-testid="telemetry-terms">
          <p className="text-ink">Usage reports now also include your approximate location (city and country) and time zone.</p>
          <p className="mt-1 text-ink-faint">Until you accept, yours are sent without them, as you agreed before. Or turn reports off above.</p>
          <button type="button" className="btn btn-outline btn-sm mt-2" onClick={() => update({ telemetry: acceptTelemetryTerms(settings.telemetry ?? {}) })}>Accept the updated reports</button>
        </div>
      )}
      <ul className="mt-(--q-inline) list-disc space-y-2 pl-5 text-xs text-ink-faint">
        {TELEMETRY_PROMISES.map((p) => <li key={p}>{p}</li>)}
      </ul>
      {code && <SupportCode code={code} />}
      {on && <LinkAccount linked={settings.telemetry?.linkAccount === true} signedIn={signedIn} onChange={(linkAccount) => update({ telemetry: { ...settings.telemetry, linkAccount } })} />}
      {on && !configured && <p className="mt-(--q-inline) text-xs text-ink-faint" role="status">This build has nowhere to send reports yet, so nothing is sent.</p>}
    </SettingsSection>
  );
}

/**
 * The second, separate choice: have each report carry the signed-in Nekko
 * Cloud account id (`account_id`), so the team can find this person's errors
 * and contact them. Off by default, and reset whenever reports are turned off
 * or on (`telemetryChoice`). Signed out, it can be set but sends nothing.
 */
function LinkAccount({ linked, signedIn, onChange }: { linked: boolean; signedIn: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="mt-(--q-inline) flex items-start justify-between gap-3" data-testid="link-account">
      <span className="min-w-0 text-xs">
        <span className="text-ink">Link reports to my Nekko Cloud account</span>
        <span className="block text-ink-faint">
          So the Nekko team can find your error reports and contact you about a problem. Adds your account id, not your email, to each report. Turn it off any time.
          {!signedIn && ' Sign in to Nekko Cloud for this to take effect.'}
        </span>
      </span>
      <Toggle label="Link reports to my Nekko Cloud account" value={linked} onChange={onChange} />
    </label>
  );
}

/**
 * The install's support code: the random id its reports carry, in the form a
 * person can quote. Send feedback includes it with the app info; anyone
 * writing in another way can paste it, so the team can find their errors.
 */
function SupportCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }).catch(() => {});
  return (
    <div className="mt-(--q-inline) flex flex-wrap items-center gap-2 text-xs text-ink-faint" data-testid="support-code">
      <span>Support code</span>
      <code className="font-mono text-ink">{code}</code>
      <button type="button" className="btn btn-outline btn-sm" onClick={copy} aria-label="Copy support code">{copied ? 'Copied' : 'Copy'}</button>
      <span className="basis-full">If you contact us about a problem, include this code so we can find your error reports. It changes each time you turn reports off and on.</span>
    </div>
  );
}
