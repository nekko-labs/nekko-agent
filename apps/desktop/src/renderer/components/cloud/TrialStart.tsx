/**
 * The one-step trial start in Settings > Account > Plan and billing:
 * monthly or yearly, then a payment method now or start without a card.
 *
 * An Electron window has no Apple Pay or Google Pay, so wallets are one button,
 * "Continue in your browser", which opens the same step on nekkoagent.com
 * (`/account?start=trial`). Cards work here (named test cards while billing is
 * simulated). Wording is shared with the website: see ../../trialStart.ts.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cloudError } from '@nekko-agent/shared';
import { ChoiceList } from '../SettingsSection.js';
import { useBillingApi } from './billingApi.js';
import { CardChoices } from './PayCards.js';
import {
  type TrialInterval, type TrialPriceBilling, type TrialDaysBilling,
  TEST_CARDS, trialDays, headline, yearlySaving, priceText, endDate, termsText, noCardText,
  startedText, describeMethod, trialStartUrl, requiresWaiverForCountry,
  COUNTRY_LABEL, COUNTRY_PLACEHOLDER,
} from '../../trialStart.js';
import { reducedMotionQuery } from '../../motion.js';
import { tx, useTexts } from '../../texts.js';

// ---------------------------------------------------------------------------
// Country list: all ISO 3166-1 alpha-2 codes, named with Intl.DisplayNames,
// sorted by English display name. Generated once at module load.
// Must stay in sync with the BILLING_COUNTRIES list in trial-start.js.
// ---------------------------------------------------------------------------
const _ALL_COUNTRY_CODES = [
  'AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AS','AT','AU','AW','AX','AZ',
  'BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR','BS','BT','BV','BW','BY','BZ',
  'CA','CC','CD','CF','CG','CH','CI','CK','CL','CM','CN','CO','CR','CU','CV','CW','CX','CY','CZ',
  'DE','DJ','DK','DM','DO','DZ',
  'EC','EE','EG','EH','ER','ES','ET',
  'FI','FJ','FK','FM','FO','FR',
  'GA','GB','GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT','GU','GW','GY',
  'HK','HM','HN','HR','HT','HU',
  'ID','IE','IL','IM','IN','IO','IQ','IR','IS','IT',
  'JE','JM','JO','JP',
  'KE','KG','KH','KI','KM','KN','KP','KR','KW','KY','KZ',
  'LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY',
  'MA','MC','MD','ME','MF','MG','MH','MK','ML','MM','MN','MO','MP','MQ','MR','MS','MT','MU','MV','MW','MX','MY','MZ',
  'NA','NC','NE','NF','NG','NI','NL','NO','NP','NR','NU','NZ',
  'OM',
  'PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PW','PY',
  'QA',
  'RE','RO','RS','RU','RW',
  'SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM','SN','SO','SR','SS','ST','SV','SX','SY','SZ',
  'TC','TD','TF','TG','TH','TJ','TK','TL','TM','TN','TO','TR','TT','TV','TW','TZ',
  'UA','UG','UM','US','UY','UZ',
  'VA','VC','VE','VG','VI','VN','VU',
  'WF','WS',
  'YE','YT',
  'ZA','ZM','ZW',
];

function buildCountryList(): { code: string; name: string }[] {
  let dn: Intl.DisplayNames | null = null;
  try { dn = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { /* unavailable */ }
  return _ALL_COUNTRY_CODES
    .map((code) => ({ code, name: (dn ? dn.of(code) : null) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

const BILLING_COUNTRIES = buildCountryList();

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
  useTexts();
  const { request } = useBillingApi();
  const [interval, setInterval] = useState<TrialInterval>('month');
  const [age, setAge] = useState(false);
  const [waiver, setWaiver] = useState(false);
  const [countryCode, setCountryCode] = useState('');
  // The server asked for the waiver after the payment method's country said so.
  const [serverAsksWaiver, setServerAsksWaiver] = useState(false);
  // Tax-inclusive prices for the chosen country (read-only preview), so the buyer sees the total
  // before pressing anything. null while loading or when it failed.
  const [preview, setPreview] = useState<TrialPriceBilling['display']>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [previewTry, setPreviewTry] = useState(0);
  const [cardOpen, setCardOpen] = useState(false);
  const [cardId, setCardId] = useState(TEST_CARDS[0].id);
  const [declined, setDeclined] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [started, setStarted] = useState<Started | null>(null);
  // Which button was pressed, and whether it has finished: the label goes Start, Starting, Started.
  const [pressed, setPressed] = useState<'card' | 'no-card' | null>(null);
  const [done, setDone] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);

  const withDays = trialDays(billing, true);
  const noCardDays = trialDays(billing, false);
  const now = useMemo(() => Date.now(), []);
  const saving = yearlySaving(billing);
  // With a country chosen, price it for that country (never the on-file country's prices).
  const view: TrialStartBilling = countryCode ? { ...billing, display: preview } : billing;
  const price = priceText(view, interval);

  // The waiver is asked when the server says so (a country on file, or the method's country),
  // or when the buyer picked an EU/EEA/UK country. In the region the buttons wait for the prices.
  const inRegion = requiresWaiverForCountry(countryCode, false);
  const waiverRequired = billing.requiresWithdrawalWaiver || serverAsksWaiver || inRegion;
  const priceReady = !inRegion || !!preview;
  const ok = age && (!waiverRequired || waiver) && !!countryCode && priceReady && !busy;

  useEffect(() => {
    setPreview(null);
    setPreviewFailed(false);
    if (!countryCode) return;
    let stale = false;
    request<{ display?: TrialPriceBilling['display'] }>('GET', `/v1/billing/plans?country=${encodeURIComponent(countryCode)}`)
      .then((res) => { if (!stale) setPreview(res?.display ?? null); })
      .catch(() => { if (!stale) setPreviewFailed(true); });
    return () => { stale = true; };
  }, [countryCode, previewTry, request]);
  const simulated = billing.mode === 'simulated';
  const hasWallets = (billing.wallets?.length ?? 0) > 0;

  // The message opens above the buttons and is read out: focus moves to it. Choices are kept.
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  // The confirmation is read out: focus moves to its headline.
  useEffect(() => { if (started) resultRef.current?.focus(); }, [started]);

  const start = async (method: string | null, button: 'card' | 'no-card') => {
    if (!ok) return;
    setBusy(true);
    setPressed(button);
    setDone(false);
    setError('');
    setDeclined(null);
    try {
      const res = await request<Started>('POST', '/v1/billing/trial', {
        interval,
        ageConfirmed: true,
        ...(method ? { method } : {}),
        ...(offerCode ? { code: offerCode } : {}),
        ...(countryCode ? { buyerCountry: countryCode } : {}),
        ...(waiverRequired && waiver ? { withdrawalWaiver: true } : {}),
      });
      // Done: the button says Started for a beat (none with Reduce Motion), then the confirmation takes its place.
      setDone(true);
      const reduce = typeof window.matchMedia === 'function' && reducedMotionQuery().matches;
      if (!reduce) await new Promise((r) => window.setTimeout(r, 360));
      setStarted(res);
    } catch (e) {
      const rawMsg = cloudError(e);
      if (rawMsg.includes('withdrawal-waiver-required')) {
        // The payment method's country asks for the waiver although the declared one did not.
        setServerAsksWaiver(true);
        setError('The waiver below is needed for this payment method. Tick it and try again.');
      } else {
        if (rawMsg.includes('payment-method-declined')) setDeclined(method);
        setError(rawMsg.includes('payment-method-declined')
          ? tx('That card was declined. Try another card, or continue in your browser to use a wallet.')
          : rawMsg);
      }
    } finally { setBusy(false); setPressed(null); setDone(false); }
  };

  if (started) {
    const text = startedText({
      endIso: started.trialEndsAt,
      price,
      method: describeMethod(started.paymentMethod),
    });
    return (
      <div className="trial-arrive mt-(--q-inline)" data-testid="trial-started">
        <p ref={resultRef} tabIndex={-1} className="trial-focus text-sm font-medium text-ink">{text.title}</p>
        <p className="mt-(--q-tight) text-sm text-ink">{text.lead}</p>
        <p className="mt-(--q-tight) text-xs text-ink-soft">{text.next}</p>
        <button className="btn btn-primary mt-(--q-inline)" onClick={() => void onDone()} data-testid="trial-started-done">
          {tx('Go to your plan')}
        </button>
      </div>
    );
  }

  return (
    <div className="mt-(--q-inline)" data-testid="trial-start-step">
      <p className="text-sm font-medium text-ink" data-testid="trial-headline">{headline(withDays)}</p>
      {email && <p className="mt-(--q-tight) text-xs text-ink-faint">{tx('For {email}', { email })}</p>}

      <ChoiceList<TrialInterval>
        label={tx('Billing interval')}
        value={interval}
        onChange={setInterval}
        items={[
          { value: 'month', label: tx('Monthly'), detail: priceText(view, 'month') },
          { value: 'year', label: tx('Yearly'), detail: `${priceText(view, 'year')}${saving ? `, save ${saving}%` : ''}` },
        ]}
      />

      <div className="mt-(--q-inline)">
        <label className="block text-xs text-ink-soft" data-testid="trial-country-label">
          <span className="block mb-1 font-medium">{COUNTRY_LABEL}</span>
          <select
            className="w-full min-h-8 rounded-lg bg-surface-2 px-3 text-sm text-ink focus-visible:ring-2 focus-visible:ring-(--ring)"
            value={countryCode}
            onChange={(e) => {
              const next = e.target.value;
              // Leaving the region clears the tick, so the waiver is given again if it comes back.
              if (!billing.requiresWithdrawalWaiver && !serverAsksWaiver && !requiresWaiverForCountry(next, false)) setWaiver(false);
              setCountryCode(next);
            }}
            data-testid="trial-country-select"
          >
            <option value="">{COUNTRY_PLACEHOLDER}</option>
            {BILLING_COUNTRIES.map(({ code, name }) => (
              <option key={code} value={code}>{name}</option>
            ))}
          </select>
        </label>
        {previewFailed && inRegion && (
          <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{tx('Could not load the price for this country.')}{' '}
            <button type="button" className="underline" onClick={() => setPreviewTry((n) => n + 1)} data-testid="trial-price-retry">{tx('Try again')}</button>
          </p>
        )}
      </div>

      <div className="mt-(--q-inline) space-y-2" aria-live="polite">
        <label className="flex items-start gap-2 text-xs" data-testid="trial-age-confirm">
          <input type="checkbox" className="mt-0.5 shrink-0" checked={age} onChange={(e) => setAge(e.target.checked)} />
          <span>I confirm I am 18 or older.</span>
        </label>
        {waiverRequired && (
          <label className="trial-open flex items-start gap-2 text-xs" data-testid="trial-withdrawal-waiver">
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
            {tx('Continue in your browser')}
          </button>
        )}
        <button
          className={`btn ${hasWallets ? 'btn-ghost' : 'btn-primary'}`}
          disabled={!ok}
          aria-expanded={cardOpen}
          onClick={() => setCardOpen((o) => !o)}
          data-testid="trial-use-card"
        >
          {tx('Use a card')}
        </button>
      </div>
      {hasWallets && (
        <p className="mt-(--q-tight) text-2xs text-ink-faint">{tx('Apple Pay and Google Pay open in your browser.')}</p>
      )}

      {cardOpen && (
        <div className="trial-open mt-(--q-inline)" data-testid="trial-card-panel">
          {simulated && (
            <>
              <p className="text-2xs text-ink-faint">Test mode. Pick a test card. No real card is used and nothing is charged.</p>
              <CardChoices value={cardId} onPick={(id) => { setCardId(id); setDeclined(null); }} declined={declined} disabled={busy} />
            </>
          )}
          <button className="btn btn-primary mt-(--q-inline)" disabled={!ok} aria-busy={pressed === 'card'} onClick={() => void start(cardId, 'card')} data-testid="trial-card-start">
            <PressLabel idle={tx('Start free trial')} pressed={pressed === 'card'} done={done && pressed === 'card'} />
          </button>
        </div>
      )}

      {error && <p ref={errorRef} tabIndex={-1} role="alert" className="trial-open trial-focus mt-(--q-tight) text-xs text-danger-text">{error}</p>}

      <p className="mt-(--q-inline) text-2xs text-ink-faint" data-testid="trial-terms">
        <span key={`${interval}-${price}`} className="trial-swap">{termsText({ interval, price, days: withDays, endIso: endDate(now, withDays) })}</span>{' '}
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
          aria-busy={pressed === 'no-card'}
          onClick={() => void start(null, 'no-card')}
          data-testid="trial-no-card"
        >
          <PressLabel idle={tx('Start without a card')} pressed={pressed === 'no-card'} done={done && pressed === 'no-card'} />
        </button>
        <p className="mt-(--q-tight) text-2xs text-ink-faint">{noCardText({ days: noCardDays, endIso: endDate(now, noCardDays) })}</p>
      </div>
    </div>
  );
}

/** A button's label through a press: the words, then a spinner and Starting, then a check and Started. */
function PressLabel({ idle, pressed, done }: { idle: string; pressed: boolean; done: boolean }) {
  if (!pressed) return <>{idle}</>;
  return (
    <span className="inline-flex items-center gap-2">
      {done ? <span aria-hidden className="trial-done-mark">{'✓'}</span> : <span aria-hidden className="trial-spinner" />}
      <span className="trial-swap">{done ? tx('Started') : tx('Starting…')}</span>
    </span>
  );
}
