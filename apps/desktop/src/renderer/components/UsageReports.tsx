import { useEffect, useState } from 'react';
import { TELEMETRY_PROMISES, supportCode, telemetryChoice, type AppSettings } from '@nekko-agent/shared';
import { Toggle } from './primitives/Toggle.js';
import { SettingsSection } from './SettingsSection.js';

/** Settings > Help out the Nekko Team: the opt-in usage and crash reports, with what they promise. */
export function UsageReportsSection({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const on = settings.telemetry?.enabled === true;
  const [configured, setConfigured] = useState(true);
  useEffect(() => {
    window.nekko.telemetryStatus().then((s) => setConfigured(s.configured), () => {});
  }, []);
  const code = on ? supportCode(settings.telemetry?.installId) : null;
  return (
    <SettingsSection
      id="usage-reports"
      title="Help improve Nekko Agent"
      help={<>Send anonymous usage and crash reports. Every send shows in Settings &gt; Connections.</>}
      actions={<Toggle label="Send anonymous usage and crash reports" value={on} onChange={(v) => update({ telemetry: telemetryChoice(v) })} />}
    >
      <ul className="mt-(--q-inline) list-disc space-y-2 pl-5 text-xs text-ink-faint">
        {TELEMETRY_PROMISES.map((p) => <li key={p}>{p}</li>)}
      </ul>
      {code && <SupportCode code={code} />}
      {on && !configured && <p className="mt-(--q-inline) text-xs text-ink-faint" role="status">This build has nowhere to send reports yet, so nothing is sent.</p>}
    </SettingsSection>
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
