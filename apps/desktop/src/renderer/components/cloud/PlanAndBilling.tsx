import { useEffect, useState } from 'react';
import { type BillingPlan, type ReferralInfo, type TeamFeatureState, type TeamFeatures, cloudError } from '@nekko-agent/shared';
import { QuietTabs } from '../primitives/Quiet.js';
import { attributeSavedReferral, clearOffer, normalizeOfferCode, readOffer, saveOffer } from '../../offerCode.js';

/**
 * Settings > Nekko Cloud, under the account (#2724). Shown only when billing is
 * switched on for this account: Upgrade on Free, Manage billing on a paid
 * plan. Both open a Stripe page in the browser; the plan follows when the
 * window comes back.
 */
export function PlanRow({ plan }: { plan: string }) {
  const paid = plan === 'pro' || plan === 'team';
  const [pro, setPro] = useState<BillingPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState<string | null>(() => readOffer());
  const [typing, setTyping] = useState('');
  const [entering, setEntering] = useState(false);

  useEffect(() => {
    if (paid) return;
    void attributeSavedReferral((c) => window.nekko.cloudReferralAttribute(c));
    let live = true;
    window.nekko.cloudBillingPlans()
      .then((r) => { if (live) setPro(r.plans.find((p) => p.id === 'pro') ?? null); })
      .catch((e) => { if (live) setError(cloudError(e)); });
    return () => { live = false; };
  }, [paid]);

  const open = async (get: () => Promise<{ url: string; codeStatus?: string }>) => {
    setBusy(true);
    setError('');
    try {
      const { url, codeStatus } = await get();
      // A code the service does not honour (ended, unknown) is dropped; checkout went ahead at the standard price.
      if (codeStatus && codeStatus !== 'applied' && codeStatus !== 'none') { clearOffer(); setCode(null); }
      await window.nekko.openPath(url);
      window.addEventListener('focus', () => { void window.nekko.cloudRefresh().catch(() => {}); }, { once: true });
    } catch (e) {
      setError(cloudError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sync-row" data-testid="billing-plan">
      <div className="min-w-0 text-sm">
        {paid ? (
          <>
            <div className="font-medium text-ink">Billing</div>
            <div className="mt-(--q-tight) text-xs text-ink-faint">Change your card, see invoices or cancel, on Stripe.</div>
          </>
        ) : (
          <>
            <div className="font-medium text-ink">Nekko Cloud Pro{pro && <span className="ml-2 font-normal text-ink-soft" data-testid="billing-price">{price(pro)}</span>}</div>
            <div className="mt-(--q-tight) text-xs text-ink-faint">Synced chats, Nekko Cloud machines, organizations and, soon, sharing artifacts and designs by link. For Enterprise, email hello@nekkoagent.com.</div>
            {code ? (
              <div className="mt-(--q-tight) text-xs text-ink-soft" data-testid="billing-offer">
                Offer <b>{code}</b> applies at checkout.{' '}
                <button className="underline" onClick={() => { clearOffer(); setCode(null); }}>Remove</button>
              </div>
            ) : entering ? (
              <form className="mt-(--q-tight) flex gap-2" onSubmit={(e) => {
                e.preventDefault();
                const saved = saveOffer(typing);
                if (saved) { setCode(saved); setEntering(false); setTyping(''); } else setError('That is not a valid code.');
              }}>
                <input className="input py-1 text-xs" aria-label="Offer code" value={typing} onChange={(e) => setTyping(e.target.value)} data-testid="billing-code-input" />
                <button className="btn btn-ghost py-1! text-xs!" type="submit" disabled={!normalizeOfferCode(typing)}>Apply</button>
              </form>
            ) : (
              <button className="mt-(--q-tight) text-xs text-ink-faint underline" onClick={() => setEntering(true)} data-testid="billing-have-code">Have a code?</button>
            )}
          </>
        )}
        {error && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{error}</p>}
      </div>
      {paid ? (
        <button className="btn btn-ghost shrink-0 py-1! text-xs!" disabled={busy} onClick={() => void open(() => window.nekko.cloudBillingPortal())} data-testid="billing-manage">
          {busy ? 'Opening…' : 'Manage billing'}
        </button>
      ) : (
        <button className="btn btn-primary shrink-0 py-1! text-xs!" disabled={busy || !pro} onClick={() => void open(() => window.nekko.cloudBillingCheckout('pro', code ?? undefined))} data-testid="billing-upgrade">
          {busy ? 'Opening…' : 'Upgrade'}
        </button>
      )}
    </div>
  );
}

/**
 * Invite friends, under Settings > Nekko Cloud's account on a paid plan: the
 * personal link, how many friends joined and what it has earned. Each friend
 * who pays gets a free start and credits the account a month of credit,
 * up to a yearly cap (the terms come from the service's settings).
 */
export function InviteFriends({ plan }: { plan: string }) {
  const paid = plan === 'pro' || plan === 'team';
  const [info, setInfo] = useState<ReferralInfo | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!paid) return;
    let live = true;
    window.nekko.cloudReferral().then((r) => { if (live) setInfo(r); }).catch(() => { if (live) setInfo(null); });
    return () => { live = false; };
  }, [paid]);

  if (!paid || !info || !info.eligible) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(info.link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch { /* the link is also selectable on screen */ }
  };
  return (
    <div className="sync-row" data-testid="invite-friends">
      <div className="min-w-0 text-sm">
        <div className="font-medium text-ink">Invite friends</div>
        <div className="mt-(--q-tight) text-xs text-ink-faint">
          {info.friendTrialDays > 0 ? `They get their first ${info.friendTrialDays} days of Pro free. ` : ''}You get credit for each friend who subscribes, up to {info.capPerYear} a year.
        </div>
        <div className="mt-(--q-tight) select-all truncate text-xs text-ink-soft" data-testid="invite-link">{info.link}</div>
        <div className="mt-(--q-tight) text-xs text-ink-faint" data-testid="invite-count">
          {info.referred === 1 ? '1 friend joined' : `${info.referred} friends joined`}, {info.creditedThisYear} of {info.capPerYear} credits earned this year.
        </div>
      </div>
      <button className="btn btn-ghost shrink-0 py-1! text-xs!" onClick={() => void copy()} data-testid="invite-copy">{copied ? 'Copied' : 'Copy link'}</button>
    </div>
  );
}

const STATES: { value: TeamFeatureState; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'team', label: 'Team only' },
  { value: 'on', label: 'Everyone' },
];

/** Nekko team accounts only (decision 0092): switch unreleased Cloud features. */
export function TeamSwitches() {
  const [team, setTeam] = useState<TeamFeatures | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    window.nekko.cloudTeamFeatures().then((t) => { if (live) setTeam(t); }).catch((e) => { if (live) setError(cloudError(e)); });
    return () => { live = false; };
  }, []);

  const set = async (state: TeamFeatureState) => {
    if (state === 'on' && !window.confirm('Show Upgrade and Manage billing to every Nekko Cloud account?')) return;
    setBusy(true);
    setError('');
    try {
      setTeam(await window.nekko.cloudSetTeamFeature('billing', state));
    } catch (e) {
      setError(cloudError(e));
    } finally {
      setBusy(false);
    }
  };

  const available = team?.available.includes('billing') ?? false;
  return (
    <div className="sync-row flex-wrap" data-testid="team-switches">
      <div className="min-w-0 text-sm">
        <div className="font-medium text-ink">Plans and billing <span className="ml-1 text-xs font-normal text-ink-faint">Nekko team</span></div>
        <div className="mt-(--q-tight) text-xs text-ink-faint">
          {team && !available ? 'Stripe isn\'t set up on Nekko Cloud yet, so this stays hidden whatever it\'s set to.' : 'Who sees Upgrade and Manage billing. Only the Nekko team sees this switch.'}
        </div>
        {error && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{error}</p>}
      </div>
      <QuietTabs role="radiogroup" label="Who sees plans and billing" className="shrink-0"
        items={STATES.map((s) => ({ ...s, disabled: busy || !team }))}
        value={team?.features.billing ?? null} onChange={(s) => void set(s)} />
    </div>
  );
}

export function planLabel(plan?: string) {
  return plan === 'team' ? 'Nekko Cloud Enterprise' : plan === 'pro' ? 'Nekko Cloud Pro' : 'Free plan';
}

export function price(p: BillingPlan) {
  if (p.placeholder) return p.placeholder;
  // Stripe counts in the currency's smallest unit: cents for USD, whole yen for JPY.
  const currency = p.currency.toUpperCase();
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const value = p.amount / 10 ** digits;
  const f = new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: Number.isInteger(value) ? 0 : digits });
  return `${f.format(value)} a ${p.interval}`;
}
