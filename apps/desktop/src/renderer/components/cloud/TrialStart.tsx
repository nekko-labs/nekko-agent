/**
 * The one-step trial start in Settings > Account > Plan and billing:
 * monthly or yearly, then a payment method now or start without a card.
 *
 * An Electron window has no Apple Pay or Google Pay, so wallets are one button,
 * "Continue in your browser", which opens the same step on nekkoagent.com
 * (`/account?start=trial`). Cards work here (named test cards while billing is
 * simulated). Wording is shared with the website: see ../../trialStart.ts.
 */

import React, { useMemo, useState } from 'react';
import { cloudError } from '@nekko-agent/shared';
import { ChoiceList } from '../SettingsSection.js';
import { cloudApi } from '../../cloudApiHelper.js';
import {
  type TrialInterval, type TrialPriceBilling, type TrialDaysBilling,
  TEST_CARDS, trialDays, headline, yearlySaving, priceText, endDate, termsText, noCardText,
  startedText, describeMethod, trialStartUrl,
} from '../../trialStart.js';

export interface TrialStartBilling extends TrialPriceBilling, TrialDaysBilling {
  mode: 'simulated' | 'stripe';
  wallets?: string[];
  requiresWithdrawalWaiver: boolean;
}

interface Started {
  trialEndsAt: string;
  trialDays: number;
  paymentMethod: { brand: string; last4: string; wallet: string | null } | null;
}

export function TrialStart({ billing, email, offerCode, onDone }: {
  billing: TrialStartBilling;
  email?: string;
  offerCode?: string;
  onDone: () => Promise<void>;
}) {
  const [interval, setInterval] = useState<TrialInterval>('month');
  const [age, setAge] = useState(false);
  const [waiver, setWaiver] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [cardId, setCardId] = useState(TEST_CARDS[0].id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [started, setStarted] = useState<Started | null>(null);

  const withDays = trialDays(billing, true);
  const noCardDays = trialDays(billing, false);
  const now = useMemo(() => Date.now(), []);
  const saving = yearlySaving(billing);
  const price = priceText(billing, interval);
  const ok = age && (!billing.requiresWithdrawalWaiver || waiver) && !busy;
  const simulated = billing.mode === 'simulated';
  const hasWallets = (billing.wallets?.length ?? 0) > 0;

  const start = async (method: string | null) => {
    if (!ok) return;
    setBusy(true);
    setError('');
    try {
      const res = await cloudApi<Started>('POST', '/v1/billing/trial', {
        interval,
        ageConfirmed: true,
        ...(method ? { method } : {}),
        ...(offerCode ? { code: offerCode } : {}),
        ...(billing.requiresWithdrawalWaiver ? { withdrawalWaiver: true } : {}),
      });
      setStarted(res);
    } catch (e) {
      const msg = cloudError(e);
      setError(msg.includes('payment-method-declined')
        ? 'That card was declined. Try another card, or continue in your browser to use a wallet.'
        : msg);
    } finally { setBusy(false); }
  };

  if (started) {
    const text = startedText({
      endIso: started.trialEndsAt,
      price: priceText(billing, interval),
      method: describeMethod(started.paymentMethod),
    });
    return (
      <div className="mt-(--q-inline)" data-testid="trial-started">
        <p className="text-sm font-medium text-ink">{text.title}</p>
        <p className="mt-(--q-tight) text-sm text-ink">{text.lead}</p>
        <p className="mt-(--q-tight) text-xs text-ink-soft">{text.next}</p>
        <button className="btn btn-primary mt-(--q-inline)" onClick={() => void onDone()} data-testid="trial-started-done">
          Go to your plan
        </button>
      </div>
    );
  }

  return (
    <div className="mt-(--q-inline)" data-testid="trial-start-step">
      <p className="text-sm font-medium text-ink" data-testid="trial-headline">{headline(withDays)}</p>
      {email && <p className="mt-(--q-tight) text-xs text-ink-faint">For {email}</p>}

      <ChoiceList<TrialInterval>
        label="Billing interval"
        value={interval}
        onChange={setInterval}
        items={[
          { value: 'month', label: 'Monthly', detail: priceText(billing, 'month') },
          { value: 'year', label: 'Yearly', detail: `${priceText(billing, 'year')}${saving ? `, save ${saving}%` : ''}` },
        ]}
      />

      <div className="mt-(--q-inline) space-y-2">
        <label className="flex items-start gap-2 text-xs" data-testid="trial-age-confirm">
          <input type="checkbox" className="mt-0.5 shrink-0" checked={age} onChange={(e) => setAge(e.target.checked)} />
          <span>I confirm I am 18 or older.</span>
        </label>
        {billing.requiresWithdrawalWaiver && (
          <label className="flex items-start gap-2 text-xs" data-testid="trial-withdrawal-waiver">
            <input type="checkbox" className="mt-0.5 shrink-0" checked={waiver} onChange={(e) => setWaiver(e.target.checked)} />
            <span>I want Nekko Cloud Pro to start now and understand I lose my 14-day right of withdrawal.</span>
          </label>
        )}
      </div>

      <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
        {hasWallets && (
          <button
            className="btn btn-primary"
            disabled={!ok}
            onClick={() => void window.nekko.openPath(trialStartUrl(interval))}
            data-testid="trial-browser"
          >
            Continue in your browser
          </button>
        )}
        <button
          className={`btn ${hasWallets ? 'btn-ghost' : 'btn-primary'}`}
          disabled={!ok}
          aria-expanded={cardOpen}
          onClick={() => setCardOpen((o) => !o)}
          data-testid="trial-use-card"
        >
          Use a card
        </button>
      </div>
      {hasWallets && (
        <p className="mt-(--q-tight) text-2xs text-ink-faint">Apple Pay and Google Pay open in your browser.</p>
      )}

      {cardOpen && (
        <div className="mt-(--q-inline)" data-testid="trial-card-panel">
          {simulated && (
            <>
              <p className="text-2xs text-ink-faint">Test mode. Pick a test card. No real card is used and nothing is charged.</p>
              <ChoiceList<string>
                label="Test card"
                value={cardId}
                onChange={setCardId}
                items={TEST_CARDS.map((c) => ({ value: c.id, label: c.label }))}
              />
            </>
          )}
          <button className="btn btn-primary mt-(--q-inline)" disabled={!ok} onClick={() => void start(cardId)} data-testid="trial-card-start">
            {busy ? 'Starting…' : 'Start free trial'}
          </button>
        </div>
      )}

      {error && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{error}</p>}

      <p className="mt-(--q-inline) text-2xs text-ink-faint" data-testid="trial-terms">
        {termsText({ interval, price, days: withDays, endIso: endDate(now, withDays) })}{' '}
        By starting you agree to the{' '}
        <button type="button" className="underline" onClick={() => void window.nekko.openPath('https://nekkoagent.com/subscription-terms')}>Subscription terms</button>
        {' '}and{' '}
        <button type="button" className="underline" onClick={() => void window.nekko.openPath('https://nekkoagent.com/privacy')}>Privacy policy</button>.
      </p>

      <div className="mt-(--q-inline)">
        <button
          type="button"
          className="text-xs text-ink-soft underline disabled:opacity-50"
          disabled={!ok}
          onClick={() => void start(null)}
          data-testid="trial-no-card"
        >
          Start without a card
        </button>
        <p className="mt-(--q-tight) text-2xs text-ink-faint">{noCardText({ days: noCardDays, endIso: endDate(now, noCardDays) })}</p>
      </div>
    </div>
  );
}
