/**
 * Settings > Account > Plan and billing.
 *
 * Shows all billing states:
 *   none         - no subscription, offer to start a free trial
 *   trialing     - trial in progress (with or without a card on file)
 *   active       - paid subscription, monthly or yearly
 *   canceled/end - active but cancels at period end
 *   past_due     - payment failed
 *
 * Routes consumed:
 *   GET  /v1/billing/account
 *   POST /v1/billing/trial            (one step: interval, optional method; see TrialStart.tsx)
 *   POST /v1/billing/payment-method   (simulated: pick from test methods)
 *   PUT  /v1/billing/details          (billing name, address, tax ID)
 *   POST /v1/billing/change/preview
 *   POST /v1/billing/change
 *   POST /v1/billing/cancel
 *   POST /v1/billing/resume
 *   GET  /v1/billing/invoices
 *   GET  /v1/billing/invoices/:id/link
 *
 * Prices are never committed; placeholder amounts are used for simulated billing.
 * Decision 10 of the private build plan: no real prices in the public repo.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { cloudError } from '@nekko-agent/shared';
import type { CloudStatus } from '@nekko-agent/shared';
import { SettingsSection, SettingRow } from '../SettingsSection.js';
import { Toggle } from '../primitives/Toggle.js';
import { InviteFriends } from './PlanAndBilling.js';
import type { TrialLegalState } from './TrialLegal.js';
import { TrialStart } from './TrialStart.js';
import { TEST_CARDS, describeMethod } from '../../trialStart.js';
import { cloudApi } from '../../cloudApiHelper.js';
import { setBillingNotices, useBillingNotices, type BillingNotice as ApiNotice } from '../../billingNotices.js';
import { BillingNoticeList } from './BillingNoticeList.js';
import { readOffer, saveOffer, clearOffer, normalizeOfferCode } from '../../offerCode.js';
import { tx, useTexts } from '../../texts.js';

// ----- API types (mirror billing-provider.ts, kept local) -----

interface PaymentMethodSummary { brand: string; last4: string; expMonth: number; expYear: number; wallet?: 'apple_pay' | 'google_pay' | null }
interface BillingDetails {
  invoiceName?: string | null; invoiceEmail?: string | null; isCompany?: boolean;
  companyName?: string | null; taxIdType?: string | null; taxIdValue?: string | null;
  addressLine1?: string | null; addressLine2?: string | null; addressCity?: string | null;
  addressRegion?: string | null; addressPostal?: string | null; addressCountry?: string | null;
}
interface UpcomingInvoicePreview { subtotalMinor: number; taxMinor: number; totalMinor: number; currency: string; date: string }
interface DisplayPrice { amountMinor: number; currency: string; taxIncluded: boolean; taxLabel: string }
interface WithdrawalInfo { eligible: boolean; until: string | null }
interface BillingAccount {
  mode: 'simulated' | 'stripe';
  plan: string; status: 'none' | 'trialing' | 'active' | 'past_due' | 'canceled';
  interval: 'month' | 'year' | null;
  trialEndsAt: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean;
  paymentMethod: PaymentMethodSummary | null; billingDetails: BillingDetails | null;
  upcomingInvoice: UpcomingInvoicePreview | null;
  earlyCardBonusAvailable: boolean; earlyCardBonusDays: number;
  trialDays?: number; trialDaysWithMethod?: number; wallets?: string[];
  prices: { monthly: number; yearly: number; currency: string };
  display: { monthly: DisplayPrice; yearly: DisplayPrice } | null;
  requiresWithdrawalWaiver: boolean;
  withdrawal: WithdrawalInfo | null;
  /** What the account should be told right now, in the API's words. */
  notices?: ApiNotice[];
}
interface ChangePreview {
  fromPlan: string; toPlan: string; fromInterval: string; toInterval: string;
  proratedCreditMinor: number; immediateChargeMinor: number;
  effectiveAt: string | null; currency: string; note: string;
}
interface InvoiceSummary {
  id: string; number: string | null; status: string;
  totalMinor: number; currency: string; paidAt: string | null; createdAt: string;
}

// ----- helpers -----

function fmt(minor: number, currency: string) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const value = minor / 10 ** digits;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: Number.isInteger(value) ? 0 : digits }).format(value);
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

/** Format a consumer-facing display price: "€20.00 incl. 20% VAT" or "$1.00" */
function fmtDisplayPrice(dp: DisplayPrice): string {
  const amount = fmt(dp.amountMinor, dp.currency);
  return dp.taxLabel ? `${amount} ${dp.taxLabel}` : amount;
}

function statusLabel(ba: BillingAccount): string {
  if (ba.status === 'none') return tx('Free plan');
  if (ba.status === 'trialing') return ba.paymentMethod ? tx('Trial (card on file)') : tx('Free trial');
  if (ba.status === 'past_due') return tx('Payment failed');
  if (ba.status === 'canceled') return tx('Canceled');
  if (ba.status === 'active' && ba.cancelAtPeriodEnd) return tx('Active (cancels at period end)');
  return tx('Active');
}

// ----- main component -----

/** What the Account page says about billing without opening it. */
export type BillingGlance = Pick<BillingAccount, 'status' | 'trialEndsAt' | 'currentPeriodEnd' | 'cancelAtPeriodEnd'>;

export function AccountBilling({ status, onBilling }: { status: CloudStatus; onBilling?: (b: BillingGlance) => void }) {
  useTexts();
  const [billing, setBilling] = useState<BillingAccount | null>(null);
  const [billingError, setBillingError] = useState('');
  const [busy, setBusy] = useState('');

  const loadBilling = useCallback(async () => {
    if (!status.signedIn) return;
    try {
      const ba = await cloudApi<BillingAccount>('GET', '/v1/billing/account');
      setBilling(ba);
      setBillingNotices(ba.notices);
      setBillingError('');
    } catch (e) { setBillingError(cloudError(e)); }
  }, [status.signedIn]);

  useEffect(() => { void loadBilling(); }, [loadBilling]);
  useEffect(() => { if (billing) onBilling?.(billing); }, [billing, onBilling]);

  if (billingError) {
    return (
      <SettingsSection bare id="account-billing" title={tx('Billing')} data-testid="account-billing">
        <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{billingError}</p>
        <button className="btn btn-ghost mt-(--q-inline) py-1 text-xs" onClick={() => void loadBilling()}>{tx('Try again')}</button>
      </SettingsSection>
    );
  }

  if (!billing) {
    return (
      <SettingsSection bare id="account-billing" title={tx('Billing')} data-testid="account-billing">
        <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Loading…')}</p>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection bare id="account-billing" title={tx('Billing')} data-testid="account-billing">
      <BillingOverview billing={billing} email={status.account?.email} busy={busy} setBusy={setBusy} setBilling={setBilling} onReload={loadBilling} />
      <BillingDetailsSection billing={billing} busy={busy} setBusy={setBusy} setBilling={setBilling} />
      <InvoicesSection billing={billing} />
    </SettingsSection>
  );
}

// ----- Withdraw from contract (Directive (EU) 2023/2673) -----
// Shown to EU/EEA/GB non-company buyers during the 14-day statutory window.

function WithdrawButton({ billing, onReload }: {
  billing: BillingAccount;
  onReload: () => Promise<void>;
}) {
  const info = billing.withdrawal;
  if (!info?.eligible) return null;

  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  const doWithdraw = async () => {
    setBusy(true);
    setError('');
    try {
      await cloudApi('POST', '/v1/billing/withdraw');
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

// ----- Billing overview (status, trial start, card, interval, cancel/resume) -----

function BillingOverview({ billing, email, busy, setBusy, setBilling, onReload }: {
  billing: BillingAccount; email?: string; busy: string;
  setBusy: (s: string) => void;
  setBilling: (b: BillingAccount) => void;
  onReload: () => Promise<void>;
}) {
  const [trialLegal, setTrialLegal] = useState<TrialLegalState>({ ageConfirmed: false, waiverAccepted: false });
  const [offerCode, setOfferCode] = useState(() => readOffer() ?? '');
  const [offerInput, setOfferInput] = useState('');
  const [showOfferInput, setShowOfferInput] = useState(false);
  const [changePreview, setChangePreview] = useState<ChangePreview | null>(null);
  const [changeError, setChangeError] = useState('');
  const [showCancel, setShowCancel] = useState(false);
  const [cancelError, setCancelError] = useState('');

  const loadPreview = async (toPlan: string, toInterval: string) => {
    setChangeError('');
    try {
      const p = await cloudApi<ChangePreview>('POST', '/v1/billing/change/preview', { toPlan, toInterval });
      setChangePreview(p);
    } catch (e) { setChangeError(cloudError(e)); }
  };

  const applyChange = async () => {
    if (!changePreview) return;
    setBusy('change');
    setChangeError('');
    try {
      await cloudApi('POST', '/v1/billing/change', {
        toPlan: changePreview.toPlan, toInterval: changePreview.toInterval,
        withdrawalWaiver: billing.requiresWithdrawalWaiver && trialLegal.waiverAccepted ? true : undefined,
      });
      setChangePreview(null);
      await onReload();
    } catch (e) { setChangeError(cloudError(e)); } finally { setBusy(''); }
  };

  const cancel = async () => {
    setBusy('cancel');
    setCancelError('');
    try {
      await cloudApi('POST', '/v1/billing/cancel');
      setShowCancel(false);
      await onReload();
    } catch (e) { setCancelError(cloudError(e)); } finally { setBusy(''); }
  };

  const resume = async () => {
    setBusy('resume');
    try {
      await cloudApi('POST', '/v1/billing/resume');
      await onReload();
    } catch (e) { setCancelError(cloudError(e)); } finally { setBusy(''); }
  };

  const { status, plan, interval, trialEndsAt, currentPeriodEnd, cancelAtPeriodEnd, paymentMethod } = billing;
  const notices = useBillingNotices();
  const noticeList = (
    <BillingNoticeList
      notices={notices}
      onAction={(action) => {
        if (action === 'resume') void resume();
        else if (action === 'add-payment-method' || action === 'update-payment-method') {
          const target = document.querySelector<HTMLElement>('[data-testid="billing-add-pm-btn"], [data-testid="billing-update-pm"]');
          target?.scrollIntoView({ block: 'center' });
          target?.focus();
        }
      }}
    />
  );

  // --- none: the one-step trial start ---
  if (status === 'none') {
    return (
      <div data-testid="billing-status-none">
        {noticeList}
        <SettingRow
          title={tx('Current plan')}
          detail={statusLabel(billing)}
          data-testid="billing-plan-label"
        />
        <TrialStart billing={billing} email={email} offerCode={offerCode || undefined} onDone={async () => { clearOffer(); await onReload(); }} />
        {/* Offer code: saved from nekko-agent://offer or typed in here */}
        <div className="mt-(--q-tight)">
          {offerCode ? (
            <p className="text-xs text-ink-faint" data-testid="offer-code-saved">
              {tx('Offer code {code} saved.').split('{code}')[0]}<strong className="text-ink">{offerCode}</strong>{tx('Offer code {code} saved.').split('{code}')[1]}{' '}
              <button className="underline" type="button" onClick={() => { clearOffer(); setOfferCode(''); }}>{tx('Remove')}</button>
            </p>
          ) : showOfferInput ? (
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); const c = normalizeOfferCode(offerInput); if (c) { saveOffer(c); setOfferCode(c); setShowOfferInput(false); setOfferInput(''); } }}>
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

  // --- trialing ---
  if (status === 'trialing') {
    const monthlyDisplay = billing.display?.monthly;
    return (
      <div data-testid="billing-status-trialing">
        {noticeList}
        <SettingRow title={tx('Current plan')} detail={tx('Trial')} data-testid="billing-plan-label" />
        {trialEndsAt && (
          <SettingRow
            title={tx('Trial ends')}
            detail={fmtDate(trialEndsAt)}
            data-testid="billing-trial-ends"
          />
        )}
        {billing.earlyCardBonusAvailable && (
          <div className="mt-(--q-inline) rounded-xl border border-(--border) bg-(--surface) px-(--q-pad) py-(--q-inline)" data-testid="billing-early-card-bonus">
            <p className="text-sm font-medium text-ink">Add a card now for extra trial days</p>
            <p className="mt-(--q-tight) text-xs text-ink-soft">
              Add your payment card before the trial ends and get extra time free.
              {monthlyDisplay && monthlyDisplay.taxLabel && (
                <> After the trial: <span data-testid="billing-price-display">{fmtDisplayPrice(monthlyDisplay)}</span> per month.</>
              )}
            </p>
            <AddPaymentMethod billing={billing} busy={busy} setBusy={setBusy} onReload={onReload} />
          </div>
        )}
        {!paymentMethod && !billing.earlyCardBonusAvailable && (
          <div className="mt-(--q-inline)">
            <p className="text-xs text-ink-soft">
              No payment method on file. Add one to subscribe when the trial ends.
              {monthlyDisplay && monthlyDisplay.taxLabel && (
                <> After the trial: <span data-testid="billing-price-display">{fmtDisplayPrice(monthlyDisplay)}</span> per month.</>
              )}
            </p>
            <AddPaymentMethod billing={billing} busy={busy} setBusy={setBusy} onReload={onReload} />
          </div>
        )}
        {paymentMethod && (
          <SettingRow
            title={tx('Payment method')}
            detail={tx('{method}, expires {date}', { method: describeMethod(paymentMethod), date: `${paymentMethod.expMonth}/${paymentMethod.expYear}` })}
            data-testid="billing-payment-method"
          />
        )}
        {billing.upcomingInvoice && (
          <SettingRow
            title={tx('Next charge')}
            detail={`${fmt(billing.upcomingInvoice.totalMinor, billing.upcomingInvoice.currency)} on ${fmtDate(billing.upcomingInvoice.date)}`}
            data-testid="billing-upcoming"
          />
        )}
        {(plan === 'pro' || plan === 'team') && <InviteFriends plan={plan} />}
        <WithdrawButton billing={billing} onReload={onReload} />
      </div>
    );
  }

  // --- active ---
  if (status === 'active') {
    const activeDisplay = interval === 'year' ? billing.display?.yearly : billing.display?.monthly;
    return (
      <div data-testid={`billing-status-active${cancelAtPeriodEnd ? '-cancels' : ''}`}>
        {noticeList}
        <SettingRow title={tx('Current plan')} detail={statusLabel(billing)} data-testid="billing-plan-label" />
        <SettingRow
          title={tx('Billing interval')}
          detail={
            <>
              {interval === 'year' ? tx('Yearly') : tx('Monthly')}
              {activeDisplay && activeDisplay.taxLabel && (
                <span className="ml-2 text-xs text-ink-faint" data-testid="billing-price-display">
                  {fmtDisplayPrice(activeDisplay)}
                </span>
              )}
            </>
          }
          control={
            interval === 'month' ? (
              <button
                className="btn btn-ghost py-1! text-xs!"
                disabled={!!busy}
                onClick={() => void loadPreview('pro', 'year')}
                data-testid="billing-switch-yearly"
              >
                {tx('Switch to yearly and save')}
              </button>
            ) : (
              <button
                className="btn btn-ghost py-1! text-xs!"
                disabled={!!busy}
                onClick={() => void loadPreview('pro', 'month')}
                data-testid="billing-switch-monthly"
              >
                {tx('Switch to monthly')}
              </button>
            )
          }
          data-testid="billing-interval"
        />
        {currentPeriodEnd && (
          <SettingRow
            title={cancelAtPeriodEnd ? tx('Access until') : tx('Next renewal')}
            detail={fmtDate(currentPeriodEnd)}
            data-testid="billing-period-end"
          />
        )}
        {billing.upcomingInvoice && !cancelAtPeriodEnd && (
          <SettingRow
            title={tx('Next charge')}
            detail={`${fmt(billing.upcomingInvoice.totalMinor, billing.upcomingInvoice.currency)} on ${fmtDate(billing.upcomingInvoice.date)}`}
            data-testid="billing-upcoming"
          />
        )}
        {paymentMethod && (
          <SettingRow
            title={tx('Payment method')}
            detail={tx('{method}, expires {date}', { method: describeMethod(paymentMethod), date: `${paymentMethod.expMonth}/${paymentMethod.expYear}` })}
            control={<AddPaymentMethod billing={billing} busy={busy} setBusy={setBusy} onReload={onReload} inline />}
            data-testid="billing-payment-method"
          />
        )}

        {/* Change plan preview modal-like area */}
        {changePreview && (
          <div className="mt-(--q-inline) rounded-xl border border-(--border) bg-(--surface) px-(--q-pad) py-(--q-inline)" data-testid="billing-change-preview">
            <p className="text-sm font-medium text-ink">{tx('Confirm plan change')}</p>
            <p className="mt-(--q-tight) text-xs text-ink-soft">{changePreview.note}</p>
            {changePreview.immediateChargeMinor > 0 && (
              <p className="mt-(--q-tight) text-xs text-ink-soft" data-testid="billing-change-charge">
                You will be charged {fmt(changePreview.immediateChargeMinor, changePreview.currency)} now.
              </p>
            )}
            {changePreview.effectiveAt && (
              <p className="mt-(--q-tight) text-xs text-ink-faint">Change takes effect {fmtDate(changePreview.effectiveAt)}.</p>
            )}
            {billing.requiresWithdrawalWaiver && (
              <label className="mt-(--q-inline) flex items-start gap-2 text-xs" data-testid="change-withdrawal-waiver">
                <input type="checkbox" className="mt-0.5 shrink-0" checked={trialLegal.waiverAccepted} onChange={(e) => setTrialLegal((s) => ({ ...s, waiverAccepted: e.target.checked }))} />
                <span>I understand that my new billing period begins immediately and waive my withdrawal right.</span>
              </label>
            )}
            {changeError && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{changeError}</p>}
            <div className="mt-(--q-inline) flex gap-2">
              <button className="btn btn-primary" disabled={!!busy || (billing.requiresWithdrawalWaiver && !trialLegal.waiverAccepted)} onClick={() => void applyChange()} data-testid="billing-change-confirm">
                {busy === 'change' ? tx('Applying…') : tx('Confirm')}
              </button>
              <button className="btn btn-ghost" disabled={!!busy} onClick={() => setChangePreview(null)} data-testid="billing-change-cancel">{tx('Cancel')}</button>
            </div>
          </div>
        )}

        {(plan === 'pro' || plan === 'team') && <InviteFriends plan={plan} />}

        <WithdrawButton billing={billing} onReload={onReload} />

        {/* Cancel / Resume flow */}
        <div className="mt-(--q-inline)">
          {cancelAtPeriodEnd ? (
            <>
              <p className="text-xs text-ink-soft" data-testid="billing-cancels-note">
                Your plan is active until {currentPeriodEnd ? fmtDate(currentPeriodEnd) : 'the end of this period'}, then it cancels. You can reactivate at any time.
              </p>
              {cancelError && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{cancelError}</p>}
              <button className="btn btn-ghost mt-(--q-inline) py-1! text-xs!" disabled={!!busy} onClick={() => void resume()} data-testid="billing-resume">
                {busy === 'resume' ? tx('Reactivating…') : tx('Reactivate subscription')}
              </button>
            </>
          ) : showCancel ? (
            <div data-testid="billing-cancel-confirm">
              <p className="text-xs text-ink-soft">
                Cancel at the end of this period ({currentPeriodEnd ? fmtDate(currentPeriodEnd) : 'next renewal'})? You keep access until then.
              </p>
              {cancelError && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{cancelError}</p>}
              <div className="mt-(--q-inline) flex flex-wrap justify-end gap-2">
                <button className="btn btn-ghost py-1! text-xs!" disabled={!!busy} onClick={() => setShowCancel(false)}>{tx('Keep subscription')}</button>
                <button className="btn btn-confirm-danger" disabled={!!busy} onClick={() => void cancel()} data-testid="billing-cancel-confirm-btn">
                  {busy === 'cancel' ? tx('Canceling…') : tx('Yes, cancel at period end')}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex justify-end">
              <button className="btn btn-quiet-danger" onClick={() => setShowCancel(true)} data-testid="billing-cancel">{tx('Cancel subscription')}</button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // --- past_due ---
  if (status === 'past_due') {
    return (
      <div data-testid="billing-status-past-due">
        {noticeList}
        <SettingRow title={tx('Current plan')} detail={statusLabel(billing)} data-testid="billing-plan-label" />
        <AddPaymentMethod billing={billing} busy={busy} setBusy={setBusy} onReload={onReload} />
      </div>
    );
  }

  // --- canceled ---
  return (
    <div data-testid="billing-status-canceled">
        {noticeList}
      <SettingRow title={tx('Current plan')} detail={statusLabel(billing)} data-testid="billing-plan-label" />
      <p className="mt-(--q-inline) text-xs text-ink-soft">{tx('Your subscription has ended. Start a new trial to get back on Pro.')}</p>
    </div>
  );
}

// ----- Add / update payment method -----

/** Simulated billing: show a picker of test card tokens. Real Stripe: open portal. */
function AddPaymentMethod({ billing, busy, setBusy, onReload, inline = false }: {
  billing: BillingAccount; busy: string;
  setBusy: (s: string) => void;
  onReload: () => Promise<void>;
  inline?: boolean;
}) {
  const [pmError, setPmError] = useState('');
  // Simulated billing uses named test methods; Stripe opens the portal.
  const [simToken, setSimToken] = useState(TEST_CARDS[0].id);

  const addCard = async () => {
    setBusy('pm');
    setPmError('');
    try {
      if (billing.mode === 'simulated') {
        await cloudApi('POST', '/v1/billing/payment-method', { test: simToken });
        await onReload();
      } else {
        // Stripe: open the portal; plan updates on window focus.
        const { url } = await cloudApi<{ url: string }>('POST', '/v1/billing/payment-method');
        await window.nekko.openPath(url);
        window.addEventListener('focus', () => { void onReload(); }, { once: true });
      }
    } catch (e) { setPmError(cloudError(e)); } finally { setBusy(''); }
  };

  if (inline) {
    return (
      <button className="btn btn-ghost py-1! text-xs!" disabled={!!busy} onClick={() => void addCard()} data-testid="billing-update-pm">
        {busy === 'pm' ? tx('Updating…') : tx('Update card')}
      </button>
    );
  }

  return (
    <div className="mt-(--q-inline)" data-testid="billing-add-pm">
      {billing.mode === 'simulated' && (
        <div className="mb-(--q-tight) flex items-center gap-2">
          <span className="text-2xs text-ink-faint">{tx('Test card:')}</span>
          <select className="quiet-field py-0.5 text-2xs" value={simToken} onChange={(e) => setSimToken(e.target.value)} data-testid="billing-sim-token">
            {TEST_CARDS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </div>
      )}
      {pmError && <p role="alert" className="mb-(--q-tight) text-xs text-danger-text">{pmError}</p>}
      <button className="btn btn-primary py-1! text-xs!" disabled={!!busy} onClick={() => void addCard()} data-testid="billing-add-pm-btn">
        {busy === 'pm' ? tx('Saving…') : tx('Add payment card')}
      </button>
    </div>
  );
}

// ----- Billing details (name, address, tax ID) -----

function BillingDetailsSection({ billing, busy, setBusy, setBilling }: {
  billing: BillingAccount; busy: string;
  setBusy: (s: string) => void;
  setBilling: (b: BillingAccount) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<BillingDetails>({});
  const [saveError, setSaveError] = useState('');

  const openEdit = () => { setDraft({ ...billing.billingDetails }); setEditing(true); setSaveError(''); };

  const save = async () => {
    setBusy('details');
    setSaveError('');
    try {
      const updated = await cloudApi<BillingAccount>('PUT', '/v1/billing/details', draft);
      setBilling(updated);
      setEditing(false);
    } catch (e) { setSaveError(cloudError(e)); } finally { setBusy(''); }
  };

  const { billingDetails: bd } = billing;
  const hasSomething = bd && (bd.invoiceName || bd.companyName || bd.addressCity || bd.addressCountry);

  return (
    <SettingsSection id="account-billing-details" title={tx('Billing details')} data-testid="billing-details">
      {!editing ? (
        <>
          <div className="mt-(--q-inline) text-xs text-ink-soft" data-testid="billing-details-preview">
            {hasSomething ? (
              <>
                {bd?.isCompany && bd.companyName && <div className="font-medium">{bd.companyName}</div>}
                {bd?.invoiceName && <div>{bd.invoiceName}</div>}
                {bd?.invoiceEmail && <div>{bd.invoiceEmail}</div>}
                {bd?.addressCity && <div>{[bd.addressCity, bd.addressRegion, bd.addressPostal].filter(Boolean).join(', ')}</div>}
                {bd?.addressCountry && <div>{bd.addressCountry}</div>}
                {bd?.taxIdValue && <div>{tx('Tax ID: {value}', { value: `${bd.taxIdType ?? ''} ${bd.taxIdValue}` })}</div>}
              </>
            ) : (
              <span className="text-ink-faint">{tx('Not set. Used on invoices.')}</span>
            )}
          </div>
          <button className="btn btn-ghost mt-(--q-inline) py-1! text-xs!" onClick={openEdit} data-testid="billing-details-edit">
            {hasSomething ? tx('Edit details') : tx('Add billing details')}
          </button>
        </>
      ) : (
        <form className="mt-(--q-inline) space-y-2" onSubmit={(e) => { e.preventDefault(); void save(); }} data-testid="billing-details-form">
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
      )}
    </SettingsSection>
  );
}

// ----- Invoices -----

function InvoicesSection({ billing }: { billing: BillingAccount }) {
  const [invoices, setInvoices] = useState<InvoiceSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const { invoices: list } = await cloudApi<{ invoices: InvoiceSummary[] }>('GET', '/v1/billing/invoices');
      setInvoices(list);
    } catch (e) { setError(cloudError(e)); } finally { setLoading(false); }
  };

  const openInvoice = async (id: string) => {
    try {
      const { url } = await cloudApi<{ url: string }>('GET', `/v1/billing/invoices/${id}/link`);
      void window.nekko.openPath(url);
    } catch { /* silently fail - invoice may no longer exist */ }
  };

  if (billing.status === 'none') return null;

  return (
    <SettingsSection id="account-billing-invoices" title={tx('Invoices')} data-testid="billing-invoices">
      {!invoices && !loading && (
        <button className="btn btn-ghost mt-(--q-inline) py-1! text-xs!" onClick={() => void load()} data-testid="billing-invoices-load">
          {tx('Load invoices')}
        </button>
      )}
      {loading && <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Loading…')}</p>}
      {error && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{error}</p>}
      {invoices && invoices.length === 0 && <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('No invoices yet.')}</p>}
      {invoices && invoices.length > 0 && (
        <ul className="-mx-2 mt-(--q-inline)" data-testid="billing-invoices-list">
          {invoices.map((inv) => (
            <li key={inv.id} className="quiet-row min-h-(--q-row) justify-between gap-3 px-2!" data-quiet-row>
              <div className="min-w-0">
                <span className="text-sm">{inv.number ?? inv.id}</span>
                <span className="ml-2 text-xs text-ink-faint">
                  {fmt(inv.totalMinor, inv.currency)} · {inv.paidAt ? fmtDate(inv.paidAt) : inv.status}
                </span>
              </div>
              <button className="btn btn-ghost quiet-row-action py-1! text-xs!" onClick={() => void openInvoice(inv.id)} data-testid={`billing-invoice-${inv.id}`}>
                {tx('Open')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
