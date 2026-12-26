import React, { useEffect, useRef, useState } from 'react';
import { limitsKeyFor, type AppSettings, type UsageSummary } from '@nekko-agent/shared';
import { SettingRow, SettingsSection } from '../components/SettingsSection.js';
import { Toggle } from '../components/primitives/Toggle.js';
import { saveSettings } from '../settingsIndex.js';
import { useProviderLimitsPortfolio } from '../useLimits.js';

const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const usd = (value: number) => money.format(value);

function Amount({ label, value, save }: { label: string; value?: number | null; save: (amount?: number) => void }) {
  return <input key={value ?? 'none'} type="number" aria-label={label} defaultValue={value ?? ''} min={0} max={1e9} step="any"
    className="quiet-field w-28 tabular-nums" placeholder="Not set" onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    onBlur={({ currentTarget: input }) => {
      if (!input.reportValidity()) return;
      const next = input.value === '' ? undefined : input.valueAsNumber;
      if (next !== value) save(next);
    }} />;
}

function Billing({ provider }: { provider: 'openai' | 'anthropic' }) {
  const input = useRef<HTMLInputElement>(null);
  const [report, setReport] = useState<Awaited<ReturnType<typeof window.nekko.billingRead>>>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function run(action: 'connect' | 'refresh' | 'disconnect') {
    setBusy(true);
    setError(false);
    try {
      if (action === 'disconnect') {
        await window.nekko.billingDisconnect(provider);
        setReport(null);
      } else if (action === 'connect' && input.current) {
        const key = input.current.value.trim();
        input.current.value = '';
        setReport(await window.nekko.billingConnect(provider, key));
      } else setReport(await window.nekko.billingRead(provider));
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  const name = provider === 'openai' ? 'OpenAI' : 'Claude';
  return <details className="py-2" onToggle={e => { if (e.currentTarget.open) void run('refresh'); }}>
    <summary className="cursor-pointer">{name} organization billing</summary>
    {error && <p role="alert">Could not update billing. Check the admin key and organization access.</p>}
    {report && <SettingRow title={usd(report.organizationUsd)} detail={'Through ' + new Date(report.endExclusiveMs).toLocaleString()} />}
    <form className="flex flex-wrap gap-3 py-2" onSubmit={e => { e.preventDefault(); void run('connect'); }}>
      <input className="quiet-field" type="password" ref={input} autoComplete="off" required placeholder={name + ' admin key'} aria-label={name + ' admin key'} />
      <button className="btn btn-ghost py-1 text-xs" disabled={busy} type="submit">{report ? 'Replace key' : 'Connect'}</button>
      <button className="btn btn-ghost py-1 text-xs" disabled={busy} type="button" onClick={() => void run('refresh')}>Refresh</button>
      {(report || error) && <button className="btn btn-ghost py-1 text-xs" type="button" disabled={busy} onClick={() => void run('disconnect')}>Disconnect</button>}
    </form>
  </details>;
}

export function UsageSettings({ settings }: { settings: AppSettings }) {
  const [data, setData] = useState<UsageSummary['spending']>();
  const [error, setError] = useState(false);
  const plans = settings.providers.filter(p => p.enabled && p.auth === 'subscription');
  const { byToken } = useProviderLimitsPortfolio(plans);
  useEffect(() => {
    let live = true;
    async function refresh() {
      try {
        const { spending } = await window.nekko.getUsageSummary();
        if (live) { setData(spending); setError(!spending); }
      } catch { if (live) setError(true); }
    }
    void refresh();
    const timer = setInterval(refresh, 60000);
    return () => { live = false; clearInterval(timer); };
  }, [settings]);
  const credentials = (data?.credentials ?? []).flatMap(({ providerId, spentUsd }) => {
    const provider = settings.providers.find(p => p.id === providerId && p.enabled && p.auth !== 'subscription');
    return provider ? [{ provider, spentUsd }] : [];
  });
  const cap = settings.monthlyBudgetUsd;
  const paid = data && data.reportedUsd + data.estimatedUsd + (data.peerUsd ?? 0);
  return <>
    <SettingsSection title="Monthly API spending" meta={data && data.month + ' · UTC'} help="Recorded calls only. Provider bills can include other apps.">
      {error && <p role="alert">Current spending is unavailable.</p>}
      {!error && !data && <p>Reading usage…</p>}
      {data && paid != null && <>
        <div className="text-2xl font-semibold tabular-nums">{usd(paid)}{cap != null && ' of ' + usd(cap)}</div>
        {cap != null && cap > 0 && <div className="my-2 h-1 overflow-hidden rounded-full" style={{ background: 'var(--surface-2)' }} role="progressbar" aria-label="Monthly spending" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(paid / cap * 100))}>
          <div className="h-full rounded-full" style={{ width: Math.min(100, paid / cap * 100) + '%', background: paid >= cap ? 'var(--danger)' : paid >= cap * 0.8 ? 'var(--warning)' : 'var(--ink-soft)', transition: 'width var(--dur-slow) var(--ease-out)' }} />
        </div>}
        {data.alertPercent && <p role="alert">Monthly spending reached the {data.alertPercent}% threshold.</p>}
        {data.peerUsd != null && <SettingRow title="Other computers" detail="Last synced paid usage" control={usd(data.peerUsd)} />}
        <SettingRow title="Reported charges" control={usd(data.reportedUsd)} />
        <SettingRow title="Estimated charges" control={usd(data.estimatedUsd)} />
        {data.unpricedRecords > 0 && <p>Some records have no price.</p>}
      </>}
    </SettingsSection>
    {credentials.length > 0 && <SettingsSection title="Spending by API key" help="Included in the monthly total. Only calls matched to a key on this computer are shown.">
      {credentials.map(({ provider, spentUsd }, index) => <SettingRow key={provider.id}
        title={provider.label || 'API key ' + (index + 1)} detail={provider.kind} control={usd(spentUsd)} />)}
    </SettingsSection>}
    <SettingsSection title="Estimated savings" help="Compared with ordinary input prices. These amounts are not billing credits.">
      {data && <>
        <SettingRow title="Prompt caching" detail="Includes cache write costs" control={usd(data.cacheNetUsd)} />
        <SettingRow title="Code mode" detail={data.codeModeNetTokens.toLocaleString() + ' net tokens'} control={usd(data.codeModeNetUsd)} />
        <SettingRow title="GPU electricity" detail={data.gpuKwh == null ? 'No NVIDIA samples' : data.gpuKwh.toFixed(5) + ' kWh · GPU only'} control={data.gpuElectricityUsd == null ? 'Not counted' : usd(data.gpuElectricityUsd)} />
      </>}
      <SettingRow title="Electricity rate" detail="USD per kWh" control={<Amount label="Electricity rate" value={settings.electricityUsdPerKwh} save={electricityUsdPerKwh => void saveSettings({ electricityUsdPerKwh: electricityUsdPerKwh ?? null })} />} />
    </SettingsSection>
    <SettingsSection title="Monthly limits" help="USD. Leave blank for no limit. Alerts at 80% and 100%.">
      <SettingRow title="Sync spending limits"
        detail="Use Nekko Cloud sync for caps and actions. Turn this on for each computer. Usage logs stay local."
        control={<Toggle label="Sync spending limits" value={settings.syncSpendingLimits === true}
          onChange={syncSpendingLimits => void saveSettings({ syncSpendingLimits })} />} />
      <SettingRow title="Share monthly spending"
        detail="Sync monthly provider amounts through Nekko Cloud. No chats or keys. Offline updates can be late. OpenRouter uses its own key reports."
        control={<Toggle label="Share monthly spending" value={settings.shareMonthlySpend === true}
          onChange={shareMonthlySpend => void saveSettings({ shareMonthlySpend })} />} />
      <SettingRow title="All paid providers" control={<Amount label="Monthly limit" value={cap} save={monthlyBudgetUsd => void saveSettings({ monthlyBudgetUsd: monthlyBudgetUsd ?? null })} />} />
      <SettingRow title="At the limit" detail="Local and subscription replies stay available." control={
        <select aria-label="At the limit" className="quiet-field" value={settings.budgetAction ?? 'pauseBackground'}
          onChange={e => void saveSettings({ budgetAction: e.target.value as AppSettings['budgetAction'] })}>
          <option value="notify">Notify only</option>
          <option value="pauseBackground">Pause paid background work</option>
          <option value="stopPaid">Stop new paid replies</option>
        </select>} />
      {data?.providers?.map(({provider,spentUsd,alertPercent}) => <SettingRow key={provider} title={provider} detail={usd(spentUsd) + (alertPercent ? ' · ' + alertPercent + '% threshold reached' : '')}
        control={<Amount label={provider + ' limit'} value={settings.providerBudgetsUsd?.[provider]} save={v => {
          const limits = { ...settings.providerBudgetsUsd };
          if (v == null) delete limits[provider]; else limits[provider] = v;
          void saveSettings({providerBudgetsUsd: limits});
        }} />} />)}
    </SettingsSection>
    {plans.length > 0 && <SettingsSection title="Subscriptions" help="Plan usage is separate from paid API calls.">
      {plans.map(p => <SettingRow key={p.id} title={p.label || p.kind} detail={byToken[limitsKeyFor(p) ?? p.id]?.windows.map(w => w.label + ' ' + w.usedPercent + '%').join(' · ') || 'No limits reported'} />)}
    </SettingsSection>}
    <SettingsSection title="Organization billing" help="Stored in the local keystore. Organization costs are shown separately. Claude reports completed UTC days.">
      <Billing provider="openai" /><Billing provider="anthropic" />
    </SettingsSection>
  </>;
}
