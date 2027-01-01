import type React from 'react';
import type { CloudStatus } from '@nekko-agent/shared';
import { tx } from '../../texts.js';
import { planWord } from '../account/cloudGlance.js';
import { SettingsBanner, type BannerTone } from '../banner/SettingsBanner.js';
import { ComputerArt } from '../fleet/ComputerArt.js';
import { BannerCat, type CatEyes } from '../look/BannerCat.js';
import { formatBytes } from '../storageFormat.js';
import { DeviceArt } from './SyncVisual.js';

const EYES: Partial<Record<BannerTone, CatEyes>> = { plan: 'happy', rest: 'shut' };

/** Your plan: its ground warms, drains or alarms with how it stands, and the cat with it. */
export function PlanBanner({ tone, children, ...rest }: { tone: 'plan' | 'trial' | 'alert' | 'rest' | 'free' } & Omit<React.ComponentProps<typeof SettingsBanner>, 'tone' | 'art'>) {
  return <SettingsBanner tone={tone} {...rest} art={<svg x="118" y="-46" width="300" height="300" viewBox="0 0 32 32"><BannerCat eyes={EYES[tone] ?? 'open'} /></svg>}>{children}</SettingsBanner>;
}
export const cloudPlanName = (status: CloudStatus): string => (status.account?.plan === 'free' ? tx('Nekko Cloud, free') : `Nekko Cloud ${planWord(status.account?.plan)}`);

/** What the plan gives, drawn. Without a paid plan it shows the same, faded. */
export function PlanHave({ status }: { status: CloudStatus }) {
  const paid = status.account?.plan === 'pro' || status.account?.plan === 'team' || status.account?.staff === true;
  const { bytes = 0, limit = 0 } = status.sync.usage ?? {};
  const syncs = !!status.account?.canSync;
  return (
    <section className="mt-(--q-section)" data-testid="plan-includes">
      <h4 className="text-sm font-semibold">{paid || syncs ? tx('What you have') : tx('What Pro adds')}</h4>
      <div className="plan-have">
        <div data-off={!syncs || undefined}>
          <div className="plan-have-art" aria-hidden="true"><DeviceArt label="PC" width={56} /><DeviceArt label="Laptop" width={56} /><DeviceArt label="Phone" width={50} /></div>
          <div className="text-sm font-medium">{tx('Sync')}</div><div className="text-xs text-ink-faint">{tx('Your chats, on every device')}</div>
        </div>
        <div data-off={!paid || undefined}>
          <div className="plan-have-art" aria-hidden="true"><ComputerArt kind="server" state="free" width={56} /><ComputerArt kind="pc" state="free" width={56} /></div>
          <div className="text-sm font-medium">{tx('Fleet')}</div><div className="text-xs text-ink-faint">{tx('Send work to any of your computers')}</div>
        </div>
        <div data-off={!limit || undefined}>
          <div className="plan-have-art" aria-hidden="true"><div className="disk-bar"><span style={{ width: `${limit ? Math.max(2, Math.min(100, (bytes / limit) * 100)) : 0}%`, background: 'var(--accent)' }} /></div></div>
          <div className="text-sm font-medium">{limit ? tx('{size}, encrypted', { size: formatBytes(limit, true) }) : tx('Encrypted storage')}</div>
          <div className="text-xs text-ink-faint">{limit ? tx('{size} used', { size: formatBytes(bytes, true) }) : tx('Only you can open it')}</div>
        </div>
      </div>
    </section>
  );
}

const DAY = 86_400_000;
/** A trial as its days: the cat walks one a day, and the green ones are yours with a card. */
export function TrialDays({ endsAt, days, bonus, now = Date.now() }: { endsAt: string; /** How long the trial is, as it stands. */ days: number; /** Days a card would add. */ bonus: number; now?: number }) {
  const left = Math.max(0, Math.ceil((Date.parse(endsAt) - now) / DAY));
  const total = Math.max(days, left);
  if (!total || total + bonus > 62) return null;
  const today = Math.min(total, total - left + 1);
  return (
    <div data-testid="trial-days">
      <div className="trial-days" role="img" aria-label={tx('Day {n} of {total}', { n: today, total })}>
        {Array.from({ length: total + bonus }, (_, i) => (
          <i key={i} style={{ '--i': i } as React.CSSProperties} data-day={i < today ? 'spent' : i >= total ? 'bonus' : undefined}>
            {i === today - 1 && <svg className="trial-walker" style={{ animationDelay: `${i * 60}ms` }} viewBox="2 3 28 25"><svg width="32" height="32" viewBox="0 0 32 32"><BannerCat eyes="open" /></svg></svg>}
          </i>
        ))}
      </div>
      <p className="mt-(--q-tight) text-xs text-ink-faint">{tx('Day {n} of {total}', { n: today, total })}.{bonus > 0 ? ` ${tx('The green days are yours if you add a card.')}` : ''}</p>
    </div>
  );
}
