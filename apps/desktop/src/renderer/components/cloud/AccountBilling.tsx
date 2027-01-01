/**
 * Settings > Account > Plan and billing (decision 0210): how the plan stands on
 * a banner, what it holds, how you pay, your invoices, and the way out.
 *
 *   none        no subscription: start a free trial
 *   trialing    a trial, with or without a card on file
 *   active      paid, monthly or yearly; `cancelAtPeriodEnd` when it is ending
 *   past_due    the payment failed
 *   canceled    it ended
 *
 * Every call goes through `useBillingApi`, so Settings > Developer can show
 * these pages with a pretend account (fakeBilling.ts). Prices are never
 * committed (Decision 10 of the private build plan): they come from the API.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { cloudError } from '@nekko-agent/shared';
import type { CloudStatus } from '@nekko-agent/shared';
import { SettingsSection, SettingRow } from '../SettingsSection.js';
import { Toggle } from '../primitives/Toggle.js';
import { SlideToggle } from '../library/SlideToggle.js';
import { BannerStats } from '../banner/SettingsBanner.js';
import { howLong } from '../account/cloudGlance.js';
import { InviteFriends } from './PlanAndBilling.js';
import { TrialStart } from './TrialStart.js';
import { describeMethod } from '../../trialStart.js';
import { setBillingNotices, useBillingNotices, type BillingNotice } from '../../billingNotices.js';
import { BillingNoticeList } from './BillingNoticeList.js';
import { readOffer, saveOffer, clearOffer, normalizeOfferCode } from '../../offerCode.js';
import { tx, useTexts } from '../../texts.js';
import { useBillingApi, type BillingAccount, type BillingDetails, type BillingGlance, type ChangePreview, type Interval, type InvoiceSummary } from './billingApi.js';
import { CardChoices, PayCard } from './PayCards.js';
import { PlanBanner, PlanHave, TrialDays, cloudPlanName } from './PlanPicture.js';

export type { BillingGlance } from './billingApi.js';

function fmt(minor: number, currency: string) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const value = minor / 10 ** digits;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: Number.isInteger(value) ? 0 : digits }).format(value);
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

/** The price of an interval as the buyer pays it, tax words included where the law asks for them. */
function priceOf(ba: BillingAccount, interval: Interval): { amount: string; tax: string } {
  const shown = ba.display?.[interval === 'year' ? 'yearly' : 'monthly'];
  if (shown) return { amount: fmt(shown.amountMinor, shown.currency), tax: shown.taxLabel };
  return { amount: fmt(interval === 'year' ? ba.prices.yearly : ba.prices.monthly, ba.prices.currency), tax: '' };
}

const DAY = 86_400_000;
/** What the banner already says; only the others show as rows. */
const ON_BANNER = new Set(['trial-ending', 'payment-failed', 'payment-retries-ended', 'cancels-on']);

export function AccountBilling({ status, onBilling, since }: { status: CloudStatus; onBilling?: (b: BillingGlance) => void; /** When the account was made. */ since?: string | null }) {
  useTexts();
  const { request, pretend } = useBillingApi();
  const [billing, setBilling] = useState<BillingAccount | null>(null);
  const [billingError, setBillingError] = useState('');
  const [busy, setBusy] = useState('');
  // Answers can land out of order, and a pretend account's after it ended.
  const seq = useRef(0);

  const loadBilling = useCallback(async () => {
    if (!status.signedIn) return;
    const mine = ++seq.current;
    try {
      const ba = await request<BillingAccount>('GET', '/v1/billing/account');
      if (mine !== seq.current) return;
      setBilling(ba);
      // The app's own notices are the real account's.
      if (!pretend) setBillingNotices(ba.notices);
      setBillingError('');
    } catch (e) { if (mine === seq.current) setBillingError(cloudError(e)); }
  }, [status.signedIn, request, pretend]);

  useEffect(() => { void loadBilling(); return () => { seq.current++; }; }, [loadBilling]);
  useEffect(() => { if (billing) onBilling?.(billing); }, [billing, onBilling]);

  if (!billing) {
    return (
      <SettingsSection bare id="account-billing" title={tx('Billing')} data-testid="account-billing">
        <PlanBanner tone={status.account?.plan === 'free' ? 'free' : 'plan'} kicker={cloudPlanName(status)} title={billingError ? tx('Could not load your plan') : tx('Loading…')} line={billingError ? undefined : ' '} />
        {billingError && <div className="mt-(--q-inline) flex flex-wrap items-center gap-3">
          <p role="alert" className="text-xs text-danger-text">{billingError}</p>
          <button type="button" className="btn" onClick={() => void loadBilling()}>{tx('Try again')}</button>
        </div>}
        <PlanHave status={status} />
      </SettingsSection>
    );
  }

  const ending = billing.cancelAtPeriodEnd && (billing.status === 'active' || billing.status === 'trialing');
  return (
    <SettingsSection bare id="account-billing" title={tx('Billing')} data-testid="account-billing">
      <div data-testid={`billing-status-${billing.status.replace('_', '-')}${ending ? '-cancels' : ''}`}>
        {/* The plan is there, but what was just done may not show yet. */}
        {billingError && <p role="alert" className="mb-(--q-inline) text-xs text-danger-text">{billingError}</p>}
        <Plan billing={billing} status={status} since={since} ending={ending} busy={busy} setBusy={setBusy} onReload={loadBilling} />
      </div>
    </SettingsSection>
  );
}

type Shared = { billing: BillingAccount; busy: string; setBusy: (s: string) => void; onReload: () => Promise<void> };

function Plan({ billing, status, since, ending, busy, setBusy, onReload }: Shared & { status: CloudStatus; since?: string | null; ending: boolean }) {
  const { request, pretend } = useBillingApi();
  const [choosing, setChoosing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const pay = useRef<HTMLDivElement>(null);
  const [saves, setSaves] = useState(0);
  const appNotices = useBillingNotices();
  const notices = (pretend ? billing.notices ?? [] : appNotices);
  const told = (kind: string): BillingNotice | undefined => notices.find((n) => n.kind === kind);

  const send = async (what: 'cancel' | 'resume') => {
    setBusy(what);
    setError('');
    try { await request('POST', `/v1/billing/${what}`); setAsking(false); await onReload(); } catch (e) { setError(cloudError(e)); } finally { setBusy(''); }
  };
  const card = useCard({ billing, setBusy, onReload, onSaved: () => setChoosing(false) });
  /** From the banner: the cards open where they are kept, in view. */
  const chooseCard = () => {
    if (billing.mode !== 'simulated') { void card.save(null); return; }
    setChoosing(true);
    requestAnimationFrame(() => { pay.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); pay.current?.querySelector<HTMLElement>('.pay-choices button')?.focus({ preventScroll: true }); });
  };

  const { trialEndsAt, currentPeriodEnd, paymentMethod, earlyCardBonusAvailable, earlyCardBonusDays } = billing;
  const interval = billing.interval ?? 'month';
  const trialing = billing.status === 'trialing';
  const end = trialing ? trialEndsAt : currentPeriodEnd;
  const bonus = trialing && earlyCardBonusAvailable ? earlyCardBonusDays : 0;
  const action = (label: string, run: () => void, id: string) => <div className="member-action ml-0!"><button type="button" className="btn" disabled={!!busy} onClick={run} data-testid={id}>{label}</button></div>;
  const pro = tx('Nekko Cloud Pro');
  // A plan that ended has no subscription left, so the service answers `none`. Its one trial is spent: offering another would only be refused.
  const given = billing.status === 'none' && billing.plan !== 'free';
  const ended = billing.status === 'canceled' || (billing.status === 'none' && !given && (billing.trialAvailable == null ? !!told('payment-retries-ended') : !billing.trialAvailable));

  const banner = () => {
    if (ending) return <PlanBanner tone="rest" kicker={pro} title={end ? tx('Ends {date}', { date: fmtDate(end) }) : tx('Ending')} line={tx('You keep everything until then. Your chats stay on your computers.')}>{action(busy === 'resume' ? tx('One moment…') : tx('Keep my plan'), () => void send('resume'), 'billing-resume')}</PlanBanner>;
    if (trialing) {
      const left = end ? Math.max(0, Math.ceil((Date.parse(end) - Date.now()) / DAY)) : 0;
      const until = end ? fmtDate(end) : '';
      return (
        <PlanBanner tone="trial" kicker={pro} title={left === 1 ? tx('1 day left to try') : tx('{n} days left to try', { n: left })}
          line={paymentMethod ? interval === 'year' ? tx('Free until {date}, then yearly.', { date: until }) : tx('Free until {date}, then monthly.', { date: until }) : tx('Free until {date}. Without a card you then move to the Free plan, and your data is kept.', { date: until })}>
          {!paymentMethod && action(bonus ? tx('Add a card, get {n} more days', { n: bonus }) : tx('Add a card'), chooseCard, 'billing-add-pm-btn')}
        </PlanBanner>
      );
    }
    if (billing.status === 'past_due') return <PlanBanner tone="alert" kicker={pro} title={tx('Payment failed')} line={told('payment-failed')?.text ?? tx('Your bank declined it. Try another card to keep syncing.')}>{action(tx('Try another card'), chooseCard, 'billing-update-pm')}</PlanBanner>;
    if (ended) return <PlanBanner tone="rest" kicker={pro} title={tx('Your plan has ended')} line={told('payment-retries-ended') ? tx('We could not take your payment. Your data is kept, and your chats stay on your computers.') : tx('You are on the Free plan. Your data is kept, and your chats stay on your computers.')} />;
    if (billing.status === 'none' && !given) return <PlanBanner tone="free" kicker={tx('Nekko Cloud')} title={tx('You are on the Free plan')} line={tx('Pro keeps your chats in sync and puts your computers to work together.')} />;
    const months = since ? Date.parse(since) : NaN;
    const stats = [
      ...(Number.isFinite(months) ? [{ value: howLong(months), label: tx('with Nekko Cloud') }] : []),
      ...(status.sync.chats > 0 ? [{ value: status.sync.chats.toLocaleString(), label: status.sync.chats === 1 ? tx('chat kept safe') : tx('chats kept safe') }] : []),
    ];
    return <PlanBanner tone="plan" kicker={given ? cloudPlanName({ ...status, account: { ...status.account!, plan: billing.plan as never } }) : pro} title={tx('Active')} line={end ? tx('Renews {date}', { date: fmtDate(end) }) : undefined}>{stats.length > 0 && <BannerStats items={stats} />}</PlanBanner>;
  };

  const rest = notices.filter((n) => !ON_BANNER.has(n.kind));
  const has = trialing || billing.status === 'active' || billing.status === 'past_due';
  return (
    <>
      {banner()}
      {error && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{error}</p>}
      {trialing && end && !ending && <TrialDays endsAt={end} bonus={bonus} days={(paymentMethod ? billing.trialDaysWithMethod : undefined) ?? billing.trialDays ?? 0} />}
      {rest.length > 0 && <div className="mt-(--q-group)"><BillingNoticeList notices={rest} onAction={(a) => { if (a === 'resume') void send('resume'); else if (a !== 'view-plan') chooseCard(); }} /></div>}
      {billing.status === 'none' && !ended && !given && <StartTrial billing={billing} email={status.account?.email} onReload={onReload} />}
      <PlanHave status={status} />
      {has && (
        <section className="mt-(--q-section)" data-testid="billing-pay">
          <HowYouPay billing={billing} saves={saves} ending={ending} busy={busy} setBusy={setBusy} onReload={onReload} />
          <div ref={pay} className="@container">
            <div className={paymentMethod ? 'pay-row' : 'mt-(--q-inline)'}>
              {paymentMethod && <PayCard method={paymentMethod} dealt={card.changed} />}
              <div className="min-w-0">
                <SettingRow title={tx('Card')} data-testid="billing-payment-method"
                  detail={paymentMethod ? tx('{method}, expires {date}', { method: describeMethod(paymentMethod), date: `${paymentMethod.expMonth}/${paymentMethod.expYear}` }) : tx('None yet')}
                  control={<button type="button" className="btn" disabled={!!busy} aria-expanded={billing.mode === 'simulated' ? choosing : undefined} onClick={() => { if (billing.mode !== 'simulated') void card.save(null); else setChoosing((c) => !c); }} data-testid="billing-change-card">{choosing ? tx('Close') : paymentMethod ? tx('Change') : tx('Add a card')}</button>} />
                <BillingDetailsRow billing={billing} busy={busy} setBusy={setBusy} onReload={onReload} onSent={() => setSaves((n) => n + 1)} />
              </div>
            </div>
            {trialing && !paymentMethod && !ending && <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('With a card, the trial becomes a paid plan when it ends and renews until you cancel, on this page.')}</p>}
            {billing.mode === 'simulated' && !pretend && !choosing && <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Test mode. Nothing real is charged.')}</p>}
            {choosing && (
              <div className="fold-in"><div>
                <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Test mode. Pick a test card. No real card is used and nothing is charged.')}</p>
                <CardChoices value={card.picked} declined={card.declined} disabled={!!busy} onPick={(id) => void card.save(id)} />
              </div></div>
            )}
            {card.message && <p role={card.declined || card.failed ? 'alert' : 'status'} className={`mt-(--q-inline) text-xs ${card.declined || card.failed ? 'text-danger-text' : 'text-ink-soft'}`}>{card.message}</p>}
          </div>
        </section>
      )}
      <Invoices billing={billing} />
      {has && !pretend && (billing.plan === 'pro' || billing.plan === 'team') && <div className="mt-(--q-section)"><InviteFriends plan={billing.plan} /></div>}
      {has && <WithdrawButton billing={billing} onReload={onReload} />}
      {(billing.status === 'active' || trialing) && !ending && (asking ? (
        <div className="fold-in mt-(--q-section)" data-testid="billing-cancel-confirm"><div className="flex flex-wrap items-center justify-end gap-2">
          <p className="min-w-48 flex-1 text-sm text-ink-soft">{end ? tx('You keep everything until {date}, and can change your mind before then.', { date: fmtDate(end) }) : tx('You keep everything until the end of this period.')}</p>
          <button type="button" className="btn" autoFocus disabled={!!busy} onClick={() => setAsking(false)}>{tx('Keep my plan')}</button>
          <button type="button" className="btn btn-confirm-danger" disabled={!!busy} onClick={() => void send('cancel')} data-testid="billing-cancel-confirm-btn">{busy === 'cancel' ? tx('Canceling…') : tx('Cancel plan')}</button>
        </div></div>
      ) : (
        <div className="mt-(--q-section) flex justify-end"><button type="button" className="btn btn-quiet-danger" disabled={!!busy} onClick={() => setAsking(true)} data-testid="billing-cancel">{trialing ? tx('Cancel trial') : tx('Cancel plan')}</button></div>
      ))}
    </>
  );
}

/** Saving a card: a named test card while billing is simulated, Stripe's own page otherwise (`null`). */
function useCard({ billing, setBusy, onReload, onSaved }: { billing: BillingAccount; setBusy: (s: string) => void; onReload: () => Promise<void>; onSaved: () => void }) {
  const { request } = useBillingApi();
  const [picked, setPicked] = useState<string | null>(null);
  const [declined, setDeclined] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState('');
  const [changed, setChanged] = useState(false);
  const save = async (test: string | null) => {
    setBusy('pm');
    setPicked(test); setDeclined(null); setFailed(false); setMessage('');
    try {
      if (test) {
        await request('POST', '/v1/billing/payment-method', { test });
        setChanged(true);
        await onReload();
        setPicked(null);
        if (billing.status === 'past_due') setMessage(tx('Card saved. Your payment is tried again with it.'));
        onSaved();
      } else {
        const { url } = await request<{ url: string }>('POST', '/v1/billing/payment-method');
        await window.nekko.openPath(url);
        window.addEventListener('focus', () => { void onReload(); }, { once: true });
      }
    } catch (e) {
      const text = cloudError(e);
      setPicked(null);
      if (text.includes('payment-method-declined')) { setDeclined(test); setMessage(tx('That card was declined. Try another one.')); } else { setFailed(true); setMessage(text); }
    } finally { setBusy(''); }
  };
  return { save, picked, declined, failed, message, changed };
}

/** The price, and monthly or yearly. Picking the other one rolls its price in and says what it would mean; nothing changes until you confirm. */
function HowYouPay({ billing, saves, ending, busy, setBusy, onReload }: Shared & { /** How many times billing details were sent from here. */ saves: number; ending: boolean }) {
  const { request } = useBillingApi();
  const interval = billing.interval ?? 'month';
  const [want, setWant] = useState<Interval | null>(null);
  const [quote, setQuote] = useState<{ for: BillingAccount; saves: number; preview: ChangePreview } | null>(null);
  // New billing details can change the tax. Once any are sent, or the account is read again, the switch needs a new quote before it can be confirmed.
  const preview = quote?.for === billing && quote.saves === saves ? quote.preview : null;
  const [waiver, setWaiver] = useState(false);
  const [error, setError] = useState('');
  const asked = useRef(0);
  const shown = want ?? interval;
  const trialing = billing.status === 'trialing';
  const canChange = billing.status === 'active' && !ending;

  const pick = async (next: Interval) => {
    const mine = ++asked.current;
    setError(''); setQuote(null); setWaiver(false);
    if (next === interval) { setWant(null); return false; }
    setWant(next);
    try {
      const p = await request<ChangePreview>('POST', '/v1/billing/change/preview', { interval: next });
      if (mine === asked.current) setQuote({ for: billing, saves, preview: p });
      return mine === asked.current;
    } catch (e) { if (mine === asked.current) setError(cloudError(e)); return false; }
  };
  const askAgain = useRef(pick);
  askAgain.current = pick;
  useEffect(() => { if (want) void askAgain.current(want); }, [billing, saves]); // eslint-disable-line react-hooks/exhaustive-deps -- picking asks for itself
  const apply = async () => {
    if (!want || !preview) return;
    setBusy('change');
    setError('');
    try {
      await request('POST', '/v1/billing/change', { interval: want, withdrawalWaiver: billing.requiresWithdrawalWaiver && waiver ? true : undefined, expectedChargeMinor: preview.immediateChargeMinor });
      await onReload();
      setWant(null); setQuote(null);
    } catch (e) {
      const text = cloudError(e);
      if (!text.includes('quote-changed')) { setError(text); return; }
      // The total moved since it was shown: nothing was charged. Show the new one, and why.
      if (await pick(want)) setError(tx('The amount changed since you opened this, so nothing was charged. Check the new one.'));
    } finally { setBusy(''); }
  };

  const month = priceOf(billing, 'month'), year = priceOf(billing, 'year');
  const next = trialing ? billing.trialEndsAt : billing.currentPeriodEnd;
  const when = next ? fmtDate(next) : '';
  // Once billing details are sent, the next charge as it was last read may be wrong until the account is read again.
  const read = useRef({ billing, saves });
  if (read.current.billing !== billing) read.current = { billing, saves };
  const upcoming = want || ending || read.current.saves !== saves ? null : billing.upcomingInvoice;
  const each = want || upcoming ? (shown === 'year' ? tx('each year') : tx('each month'))
    : ending || billing.status === 'past_due' || !next ? (interval === 'year' ? tx('each year') : tx('each month'))
      : trialing && !billing.paymentMethod ? (interval === 'year' ? tx('each year, if you add a card') : tx('each month, if you add a card'))
        : trialing ? (interval === 'year' ? tx('each year, from {date}', { date: when }) : tx('each month, from {date}', { date: when }))
          : interval === 'year' ? tx('each year, next on {date}', { date: when }) : tx('each month, next on {date}', { date: when });
  const tax = (shown === 'year' ? year : month).tax;
  return (
    <>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-3">
        <h4 className="text-sm font-semibold">{tx('How you pay')}</h4>
        {canChange && <SlideToggle options={[{ id: 'month' as const, label: tx('Monthly') }, { id: 'year' as const, label: tx('Yearly') }]} value={shown} onChange={(v) => { if (!busy) void pick(v); }} label={tx('How often you pay')} />}
      </div>
      <p className="mt-(--q-inline) flex flex-wrap items-baseline gap-x-2" data-testid="billing-price-display">
        <span className="sr-only">{(shown === 'year' ? year : month).amount}</span>
        <span className="price-roll" data-second={shown === 'year' || undefined} aria-hidden="true"><span><span>{month.amount}</span><span>{year.amount}</span></span></span>
        <span className="text-xs text-ink-faint">{tax ? `${tax} ` : ''}{each}</span>
      </p>
      {/* What will be charged, which the buyer's tax can make differ from the price. */}
      {upcoming && <p className="mt-(--q-tight) text-xs text-ink-faint" data-testid="billing-upcoming">{tx('Next charge: {amount} on {date}', { amount: fmt(upcoming.totalMinor, upcoming.currency), date: fmtDate(upcoming.date) })}</p>}
      {want && (
        <div className="fold-in" data-testid="billing-change-preview"><div>
          <div className="flex flex-wrap items-center gap-3 pt-(--q-inline)">
            <p className="min-w-48 flex-1 text-sm text-ink-soft" role="status">
              {!preview ? (error ? '' : tx('Working it out…'))
                : want === 'year'
                  ? `${preview.proratedCreditMinor > 0 ? tx('Starts today. {credit} for the unused part of this month comes off the first year.', { credit: fmt(preview.proratedCreditMinor, preview.currency) }) : tx('Starts today.')} ${preview.taxMinor ? tx('You pay {amount} now, tax included.', { amount: fmt(preview.immediateChargeMinor, preview.currency) }) : tx('You pay {amount} now.', { amount: fmt(preview.immediateChargeMinor, preview.currency) })}`
                  : preview.effectiveAt ? tx('You stay on yearly until {date}, then pay monthly.', { date: fmtDate(preview.effectiveAt) }) : tx('You pay monthly from your next renewal.')}
            </p>
            <button type="button" className="btn" disabled={busy === 'change'} onClick={() => void pick(interval)} data-testid="billing-change-cancel">{interval === 'year' ? tx('Stay yearly') : tx('Stay monthly')}</button>
            <button type="button" className="btn btn-primary" disabled={!!busy || !preview || (billing.requiresWithdrawalWaiver && !waiver)} onClick={() => void apply()} data-testid="billing-change-confirm">{busy === 'change' ? tx('Switching…') : want === 'year' ? tx('Switch to yearly') : tx('Switch to monthly')}</button>
          </div>
          {billing.requiresWithdrawalWaiver && (
            <label className="mt-(--q-inline) flex items-start gap-2 text-xs" data-testid="change-withdrawal-waiver">
              <input type="checkbox" className="mt-0.5 shrink-0" checked={waiver} onChange={(e) => setWaiver(e.target.checked)} />
              <span>I understand that my new billing period begins immediately and waive my withdrawal right.</span>
            </label>
          )}
          {error && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{error}</p>}
          {error && !preview && <button type="button" className="btn mt-(--q-inline)" disabled={!!busy} onClick={() => void pick(want)} data-testid="billing-change-retry">{tx('Try again')}</button>}
        </div></div>
      )}
    </>
  );
}

/** No plan yet: the one-step trial, and an offer code. */
function StartTrial({ billing, email, onReload }: { billing: BillingAccount; email?: string; onReload: () => Promise<void> }) {
  const { pretend } = useBillingApi();
  const [offerCode, setOfferCode] = useState(() => (pretend ? '' : readOffer() ?? ''));
  const [offerInput, setOfferInput] = useState('');
  const [showOfferInput, setShowOfferInput] = useState(false);
  return (
    <div className="mt-(--q-group)">
      <TrialStart billing={billing} email={email} offerCode={offerCode || undefined} onDone={async () => { if (!pretend) clearOffer(); await onReload(); }} />
      {/* Offer code: saved from nekko-agent://offer or typed in here */}
      <div className="mt-(--q-tight)">
        {offerCode ? (
          <p className="text-xs text-ink-faint" data-testid="offer-code-saved">
            {tx('Offer code {code} saved.').split('{code}')[0]}<strong className="text-ink">{offerCode}</strong>{tx('Offer code {code} saved.').split('{code}')[1]}{' '}
            <button className="underline" type="button" onClick={() => { if (!pretend) clearOffer(); setOfferCode(''); }}>{tx('Remove')}</button>
          </p>
        ) : showOfferInput ? (
          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); const c = normalizeOfferCode(offerInput); if (c) { if (!pretend) saveOffer(c); setOfferCode(c); setShowOfferInput(false); setOfferInput(''); } }}>
            <input
              className="quiet-field w-32 py-0.5 text-xs"
              placeholder={tx('Enter code')}
              value={offerInput}
              onChange={(e) => setOfferInput(e.target.value)}
              autoFocus
              data-testid="offer-code-input"
            />
            <button type="submit" className="btn btn-ghost py-0.5! text-xs!" disabled={!normalizeOfferCode(offerInput)}>{tx('Apply')}</button>
            <button type="button" className="btn btn-ghost py-0.5! text-xs!" onClick={() => { setShowOfferInput(false); setOfferInput(''); }}>{tx('Cancel')}</button>
          </form>
        ) : (
          <button className="text-xs text-ink-faint underline" type="button" onClick={() => setShowOfferInput(true)} data-testid="offer-code-toggle">
            {tx('Have a code?')}
          </button>
        )}
      </div>
    </div>
  );
}

// ----- Withdraw from contract (Directive (EU) 2023/2673) -----
// Shown to EU/EEA/GB non-company buyers during the 14-day statutory window.

function WithdrawButton({ billing, onReload }: {
  billing: BillingAccount;
  onReload: () => Promise<void>;
}) {
  const info = billing.withdrawal;
  const { request } = useBillingApi();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!info?.eligible) return null;

  const doWithdraw = async () => {
    setBusy(true);
    setError('');
    try {
      await request('POST', '/v1/billing/withdraw');
      setConfirming(false);
      await onReload();
    } catch (e) { setError(cloudError(e)); } finally { setBusy(false); }
  };

  const until = info.until ? fmtDate(info.until) : '';

  if (!confirming) {
    return (
      <div className="mt-(--q-inline)" data-testid="billing-withdrawal-section">
        <button
          className="btn btn-ghost py-1! text-xs! text-ink-faint!"
          onClick={() => setConfirming(true)}
          data-testid="billing-withdraw-btn"
        >
          Withdraw from contract here
        </button>
        {until && (
          <p className="mt-(--q-tight) text-2xs text-ink-faint">
            Available until {until} (statutory 14-day withdrawal right).
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mt-(--q-inline) rounded-xl border border-(--border) bg-(--surface) px-(--q-pad) py-(--q-inline)" data-testid="billing-withdrawal-confirm">
      <p className="text-sm font-medium text-ink">Withdraw from contract</p>
      <p className="mt-(--q-tight) text-xs text-ink-soft">
        You are exercising your statutory 14-day right of withdrawal. Your subscription will end immediately.
        You will receive a confirmation email. Any applicable refund will be processed within 14 days.
      </p>
      {error && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{error}</p>}
      <div className="mt-(--q-inline) flex gap-2">
        <button
          className="btn btn-confirm-danger"
          disabled={busy}
          onClick={() => void doWithdraw()}
          data-testid="billing-withdraw-confirm-btn"
        >
          {busy ? tx('Withdrawing…') : 'Confirm withdrawal'}
        </button>
        <button
          className="btn btn-ghost py-1! text-xs!"
          disabled={busy}
          onClick={() => setConfirming(false)}
        >
          {tx('Cancel')}
        </button>
      </div>
    </div>
  );
}

// ----- Billing details (name, address, tax ID) -----

function BillingDetailsRow({ billing, busy, setBusy, onReload, onSent }: Shared & { /** Sent, whether or not the answer came back. */ onSent: () => void }) {
  const { request } = useBillingApi();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<BillingDetails>({});
  const [saveError, setSaveError] = useState('');

  const openEdit = () => { setDraft({ ...billing.billingDetails }); setEditing(true); setSaveError(''); };

  const save = async () => {
    setBusy('details');
    setSaveError('');
    try {
      // The answer is about the tax ID check, not the account: read that again.
      try { await request('PUT', '/v1/billing/details', draft); } finally { onSent(); }
      await onReload();
      setEditing(false);
    } catch (e) { setSaveError(cloudError(e)); } finally { setBusy(''); }
  };

  const bd = billing.billingDetails;
  const summary = [bd?.isCompany ? bd.companyName : null, bd?.invoiceName, bd?.invoiceEmail, [bd?.addressCity, bd?.addressRegion, bd?.addressPostal].filter(Boolean).join(' '), bd?.addressCountry, bd?.taxIdValue ? tx('Tax ID: {value}', { value: bd.taxIdValue }) : null].filter(Boolean).join(', ');
  return (
    <div data-testid="billing-details">
      <SettingRow title={tx('Billing details')} detail={summary || tx('Name, address and tax ID on invoices')}
        control={<button type="button" className="btn" disabled={!!busy} aria-expanded={editing} onClick={() => (editing ? setEditing(false) : openEdit())} data-testid="billing-details-edit">{editing ? tx('Close') : bd && summary ? tx('Edit') : tx('Add')}</button>} />
      {editing && (
        <div className="fold-in"><div className="px-0.5">
        <form className="space-y-2 py-(--q-inline)" onSubmit={(e) => { e.preventDefault(); void save(); }} data-testid="billing-details-form">
          <label className="block">
            <span className="text-xs text-ink-soft">{tx('Invoice name')}</span>
            <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" value={draft.invoiceName ?? ''} onChange={(e) => setDraft({ ...draft, invoiceName: e.target.value || null })} placeholder={tx('Your name')} data-testid="billing-details-name" />
          </label>
          <label className="block">
            <span className="text-xs text-ink-soft">{tx('Invoice email (defaults to your account email)')}</span>
            <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" type="email" value={draft.invoiceEmail ?? ''} onChange={(e) => setDraft({ ...draft, invoiceEmail: e.target.value || null })} placeholder="billing@example.com" data-testid="billing-details-email" />
          </label>
          <label className="flex items-center gap-2 text-xs">
            <Toggle label={tx('This is a company')} value={draft.isCompany ?? false} onChange={(v) => setDraft({ ...draft, isCompany: v })} data-testid="billing-details-company" />
            {tx('Company billing')}
          </label>
          {draft.isCompany && (
            <>
              <label className="block">
                <span className="text-xs text-ink-soft">{tx('Company name')}</span>
                <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" value={draft.companyName ?? ''} onChange={(e) => setDraft({ ...draft, companyName: e.target.value || null })} data-testid="billing-details-company-name" />
              </label>
              <div className="flex gap-2">
                <label className="block flex-1">
                  <span className="text-xs text-ink-soft">{tx('Tax ID type')}</span>
                  <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" value={draft.taxIdType ?? ''} onChange={(e) => setDraft({ ...draft, taxIdType: e.target.value || null })} placeholder={tx('e.g. eu_vat')} data-testid="billing-details-tax-type" />
                </label>
                <label className="block flex-1">
                  <span className="text-xs text-ink-soft">{tx('Tax ID number')}</span>
                  <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" value={draft.taxIdValue ?? ''} onChange={(e) => setDraft({ ...draft, taxIdValue: e.target.value || null })} placeholder={tx('e.g. DE123456789')} data-testid="billing-details-tax-id" />
                </label>
              </div>
            </>
          )}
          <label className="block">
            <span className="text-xs text-ink-soft">{tx('Address line 1')}</span>
            <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" value={draft.addressLine1 ?? ''} onChange={(e) => setDraft({ ...draft, addressLine1: e.target.value || null })} />
          </label>
          <label className="block">
            <span className="text-xs text-ink-soft">{tx('Address line 2')}</span>
            <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" value={draft.addressLine2 ?? ''} onChange={(e) => setDraft({ ...draft, addressLine2: e.target.value || null })} />
          </label>
          <div className="flex gap-2">
            <label className="block flex-1">
              <span className="text-xs text-ink-soft">{tx('City')}</span>
              <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" value={draft.addressCity ?? ''} onChange={(e) => setDraft({ ...draft, addressCity: e.target.value || null })} />
            </label>
            <label className="block flex-1">
              <span className="text-xs text-ink-soft">{tx('Region / State')}</span>
              <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" value={draft.addressRegion ?? ''} onChange={(e) => setDraft({ ...draft, addressRegion: e.target.value || null })} />
            </label>
            <label className="block w-24">
              <span className="text-xs text-ink-soft">{tx('Postal code')}</span>
              <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" value={draft.addressPostal ?? ''} onChange={(e) => setDraft({ ...draft, addressPostal: e.target.value || null })} />
            </label>
          </div>
          <label className="block">
            <span className="text-xs text-ink-soft">{tx('Country (ISO 2-letter)')}</span>
            <input className="quiet-field mt-(--q-tight) w-full py-1 text-sm" maxLength={2} value={draft.addressCountry ?? ''} onChange={(e) => setDraft({ ...draft, addressCountry: e.target.value.toUpperCase() || null })} placeholder={tx('e.g. DE')} />
          </label>
          {saveError && <p role="alert" className="text-xs text-danger-text">{saveError}</p>}
          <div className="flex gap-2 pt-(--q-tight)">
            <button type="submit" className="btn btn-primary py-1! text-xs!" disabled={!!busy} data-testid="billing-details-save">
              {busy === 'details' ? tx('Saving…') : tx('Save')}
            </button>
            <button type="button" className="btn btn-ghost py-1! text-xs!" disabled={!!busy} onClick={() => setEditing(false)}>{tx('Cancel')}</button>
          </div>
        </form>
        </div></div>
      )}
    </div>
  );
}

// ----- Invoices -----

function Invoices({ billing }: { billing: BillingAccount }) {
  const { request } = useBillingApi();
  const [invoices, setInvoices] = useState<InvoiceSummary[] | null>(null);
  const [error, setError] = useState('');
  const [got, setGot] = useState<{ id: string; n: number } | null>(null);
  const none = billing.status === 'none';
  // `billing` is read again after every change, and a change can bring an invoice.
  useEffect(() => {
    if (none) { setInvoices(null); return; }
    let live = true;
    request<{ invoices: InvoiceSummary[] }>('GET', '/v1/billing/invoices').then((r) => { if (live) { setInvoices(r.invoices); setError(''); } }).catch((e) => { if (live) setError(cloudError(e)); });
    return () => { live = false; };
  }, [billing, none, request]);
  if (none) return null;

  const download = async (i: InvoiceSummary) => {
    setGot((g) => ({ id: i.id, n: (g?.n ?? 0) + 1 }));
    setError('');
    try {
      const { url } = await request<{ url: string }>('GET', `/v1/billing/invoices/${i.id}/link`);
      if (!url.startsWith('data:')) { await window.nekko.openPath(url); return; }
      const a = document.createElement('a');
      a.href = url;
      a.download = `${i.number ?? i.id}.html`;
      a.click();
    } catch { setError(tx('Could not get that invoice. Try again in a moment.')); }
  };
  return (
    <section className="mt-(--q-section)" data-testid="billing-invoices">
      <h4 className="text-sm font-semibold">{tx('Invoices')}</h4>
      {!invoices && !error && <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Loading…')}</p>}
      {invoices?.length === 0 && <p className="mt-(--q-inline) text-xs text-ink-faint">{billing.status === 'trialing' ? tx('None yet. Your first comes when the trial ends.') : tx('No invoices yet.')}</p>}
      {!!invoices?.length && (
        <ul className="-mx-3 mt-(--q-tight)" data-testid="billing-invoices-list">
          {invoices.map((i) => {
            const date = fmtDate(i.paidAt ?? i.createdAt);
            return (
              <li key={i.id} className="quiet-row row-in flex min-h-(--q-row) items-center gap-4">
                <span className="min-w-0 flex-1 truncate text-sm font-medium" title={i.number ?? undefined}>{date}</span>
                <span className="text-xs text-ink-soft tabular-nums">{fmt(i.totalMinor, i.currency)}, {i.paidAt ? tx('paid') : i.status}</span>
                <button key={got?.id === i.id ? got.n : 0} type="button" className="btn btn-ghost invoice-get p-1.5" data-got={got?.id === i.id || undefined} aria-label={tx('Download the invoice from {date}', { date })} onClick={() => void download(i)} data-testid={`billing-invoice-${i.id}`}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path className="invoice-arrow" d="M12 4v11m-4.5-4.5L12 15l4.5-4.5" /><path d="M5 19.5h14" /></svg>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{error}</p>}
    </section>
  );
}
