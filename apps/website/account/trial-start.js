/**
 * The one-step trial start on /account: monthly or yearly, then a wallet or a
 * card in one tap, or start without a card. Built phone first.
 *
 * Billing is simulated for now, so a wallet button starts a named test method
 * and no real wallet, card form or payment network is touched. A real provider
 * replaces the tap handlers (Express Checkout Element with a SetupIntent); see
 * spec/platform/plans-and-billing.md.
 */
import {el, feedback, clearFeedback} from './ui.js';
import {pressLabel, wait, reducedMotion, focusResult} from './trial-motion.js';
import {testMethodLabel} from './helpers.js';
import {
  WALLET_TEST_METHOD, WALLET_LABEL, TEST_CARDS, headline, trialDays, daysText, priceText, yearlySaving,
  endDate, walletsForDevice, termsText, noCardText, startedText, describeMethod, declinedText,
  requiresWaiverForCountry,
} from './trial-helpers.js';

/**
 * Complete billing country list: all ISO 3166-1 alpha-2 codes, named with
 * Intl.DisplayNames (falls back to the code itself when unavailable), sorted
 * alphabetically by English display name.
 *
 * Generated at module load time so it reflects the browser's Intl data without
 * embedding a static name table that can go stale. The code list is the same
 * 249-entry VALID_COUNTRY_CODES set kept in apps/nekko-agent-api/src/tax.ts.
 */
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

function _buildBillingCountries() {
  let dn;
  try { dn = new Intl.DisplayNames(['en'], {type: 'region'}); } catch { dn = null; }
  return _ALL_COUNTRY_CODES
    .map(code => ({ code, name: (dn ? dn.of(code) : null) || code }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

const BILLING_COUNTRIES = _buildBillingCountries();

/** What this browser can do, read once. No network. */
export function deviceEnv() {
  let applePay = false;
  try {
    applePay = typeof window.ApplePaySession === 'function' && !!window.ApplePaySession.canMakePayments();
  } catch { /* not allowed here */ }
  return {applePay, userAgent: navigator.userAgent || ''};
}

/**
 * Renders the step into `root`.
 * ctx: {api, email, interval, offerCode, onDone, env}
 */
export function renderTrialStart(root, billing, ctx) {
  const simulated = billing.mode === 'simulated';
  const withDays = trialDays(billing, true);
  const noCardDays = trialDays(billing, false);
  const wallets = walletsForDevice(billing.wallets, ctx.env || deviceEnv());
  let interval = ctx.interval === 'year' ? 'year' : 'month';
  let cardOpen = false;
  let cardId = TEST_CARDS[0];
  let busy = false;
  // No preselection: the buyer must actively choose their billing country.
  // The browser language is not where someone lives and the country decides a legal step,
  // so there is no pre-fill: the buyer chooses it.
  let selectedCountry = '';
  // What the buyer sees is priced for the chosen country: once one is picked, the API is asked
  // (read-only, nothing stored) for the tax-inclusive prices there. `view` is billing with those.
  let view = billing;
  let priceReady = true;
  let previewSeq = 0;
  // waiverVisible tracks whether the waiver row is currently shown. It is shown when
  // the server already says it is required (existing EU/EEA/UK user) or the buyer
  // selected an EU/EEA/UK country in this step.
  let waiverVisible = billing.requiresWithdrawalWaiver || requiresWaiverForCountry(selectedCountry, false);

  // The page title carries the headline, the eyebrow names the account.
  const title = root.querySelector('.page-title');
  if (title) title.textContent = headline(withDays);
  const eyebrow = root.querySelector('.page-eyebrow');
  if (eyebrow) eyebrow.textContent = 'For ' + (ctx.email || 'your account');

  const step = el('div', null, root);
  step.className = 'ts';

  if (ctx.offerCode) {
    const oc = el('div', 'Offer code saved: ' + ctx.offerCode, step);
    oc.className = 'ts-offer';
  }

  // ---- Monthly or yearly ----
  const choices = el('div', null, step);
  choices.className = 'ts-choices';
  choices.setAttribute('role', 'radiogroup');
  choices.setAttribute('aria-label', 'Billing interval');
  const choiceBtns = {};
  const choicePriceEls = {};
  const saving = yearlySaving(billing);
  for (const [value, name] of [['month', 'Monthly'], ['year', 'Yearly']]) {
    const b = el('button', null, choices);
    b.type = 'button';
    b.className = 'ts-choice';
    b.setAttribute('role', 'radio');
    b.dataset.interval = value;
    const left = el('span', null, b);
    left.className = 'ts-choice-name';
    el('span', name, left);
    if (value === 'year' && saving) el('span', 'Save ' + saving + '%', left).className = 'ts-save';
    choicePriceEls[value] = el('span', priceText(billing, value), b);
    choicePriceEls[value].className = 'ts-choice-price';
    b.onclick = () => { interval = value; paint(); };
    choiceBtns[value] = b;
  }

  // ---- Billing country ----
  const countryRow = el('div', null, step);
  countryRow.className = 'ts-country-row';
  const countryLabel = el('label', null, countryRow);
  countryLabel.className = 'ts-country-label';
  const countryLabelText = el('span', 'Billing country', countryLabel);
  void countryLabelText;
  const countrySel = el('select', null, countryLabel);
  countrySel.name = 'billing-country';
  countrySel.className = 'ts-country-select';
  // Blank placeholder: shown until the buyer makes a selection.
  const blankOpt = el('option', 'Choose your billing country', countrySel);
  blankOpt.value = '';
  for (const {code, name} of BILLING_COUNTRIES) {
    const o = el('option', name, countrySel);
    o.value = code;
  }
  countrySel.value = selectedCountry;
  countrySel.onchange = () => {
    selectedCountry = countrySel.value;
    waiverVisible = billing.requiresWithdrawalWaiver || requiresWaiverForCountry(selectedCountry, false);
    // Leaving the region hides the waiver and clears the tick, so it must be given again.
    if (!waiverVisible) waiverCheck.checked = false;
    paintWaiver();
    loadPreview();
    paint();
  };

  // Tax-inclusive prices for the chosen country, before any button can be pressed. In the
  // EU/EEA/UK the buttons stay locked until they have arrived; elsewhere a failure does not block.
  function loadPreview() {
    const seq = ++previewSeq;
    // Until the answer arrives, show the plain catalog price rather than another country's.
    view = {...billing, display: null};
    priceReady = !selectedCountry || !requiresWaiverForCountry(selectedCountry, false);
    if (!selectedCountry) { view = billing; return; }
    ctx.api('/v1/billing/plans?country=' + encodeURIComponent(selectedCountry), 'GET').then(res => {
      if (seq !== previewSeq) return;
      if (res && res.display) view = {...billing, display: res.display};
      priceReady = true;
      paint();
    }).catch(() => {
      if (seq !== previewSeq) return;
      feedback(errSlot, 'Could not load the price for this country.');
      const retry = el('button', 'Try again', errSlot.querySelector('.feedback'));
      retry.type = 'button';
      retry.className = 'ts-link';
      retry.dataset.action = 'retry-price';
      retry.onclick = () => { clearFeedback(errSlot); loadPreview(); paint(); };
      paint();
    });
  }

  // ---- Confirmations gate the payment buttons ----
  const confirms = el('div', null, step);
  confirms.className = 'ts-confirms';
  const ageRow = el('label', null, confirms);
  ageRow.className = 'check-row';
  const ageCheck = el('input', null, ageRow);
  ageCheck.type = 'checkbox';
  ageCheck.name = 'age';
  el('span', 'I confirm I am 18 or older.', ageRow);

  // Waiver row: always rendered, shown/hidden based on waiverVisible.
  const waiverRow = el('label', null, confirms);
  waiverRow.className = 'check-row required-waiver';
  confirms.setAttribute('aria-live', 'polite');
  const waiverCheck = el('input', null, waiverRow);
  waiverCheck.type = 'checkbox';
  waiverCheck.name = 'waiver';
  el('span', 'I want Nekko Cloud Pro to start now and understand I lose my 14-day right of withdrawal.', waiverRow);

  function paintWaiver() {
    waiverRow.hidden = !waiverVisible;
  }

  // Errors show right above the buttons that caused them.
  const errSlot = el('div', null, step);

  // ---- Payment ----
  const pay = el('div', null, step);
  pay.className = 'ts-pay';
  const walletBtns = [];
  wallets.forEach((id, i) => {
    const b = el('button', null, pay);
    b.type = 'button';
    b.className = 'ts-btn ' + (i === 0 ? 'ts-btn-primary' : 'ts-btn-secondary');
    b.dataset.wallet = id;
    el('span', WALLET_LABEL[id], b);
    if (simulated) el('span', 'Test', b).className = 'test-tag';
    b.onclick = () => start(WALLET_TEST_METHOD[id], id, b);
    walletBtns.push(b);
  });
  const cardBtn = el('button', 'Use a card', pay);
  cardBtn.type = 'button';
  cardBtn.className = 'ts-btn ' + (wallets.length ? 'ts-btn-secondary' : 'ts-btn-primary');
  cardBtn.dataset.action = 'card';
  cardBtn.setAttribute('aria-expanded', 'false');
  cardBtn.onclick = () => { cardOpen = !cardOpen; paint(); };

  const cardPanel = el('div', null, pay);
  cardPanel.className = 'ts-card';
  cardPanel.hidden = true;
  if (simulated) {
    el('p', 'Test mode. Pick a test card. No real card is used and nothing is charged.', cardPanel).className = 'ts-hint';
    const list = el('div', null, cardPanel);
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', 'Test card');
    for (const id of TEST_CARDS) {
      const r = el('button', testMethodLabel(id), list);
      r.type = 'button';
      r.className = 'ts-card-row';
      r.setAttribute('role', 'radio');
      r.dataset.card = id;
      r.onclick = () => { cardId = id; paint(); };
    }
  }
  const cardGo = el('button', 'Start free trial', cardPanel);
  cardGo.type = 'button';
  cardGo.className = 'ts-btn ts-btn-primary';
  cardGo.dataset.action = 'card-start';
  cardGo.onclick = () => start(cardId, null, cardGo);

  // ---- Terms ----
  const terms = el('p', null, step);
  terms.className = 'trial-legal ts-terms';
  terms.setAttribute('aria-live', 'polite');
  const termsCopy = el('span', null, terms);
  const links = el('span', null, terms);
  links.append(' By starting you agree to the ');
  const a1 = el('a', 'Subscription terms', links); a1.href = '/subscription-terms';
  links.append(' and ');
  const a2 = el('a', 'Privacy policy', links); a2.href = '/privacy';
  links.append('.');

  // ---- Start without a card, quietly ----
  const quiet = el('div', null, step);
  quiet.className = 'ts-quiet';
  const noCardBtn = el('button', 'Start without a card', quiet);
  noCardBtn.type = 'button';
  noCardBtn.className = 'ts-link';
  noCardBtn.dataset.action = 'no-card';
  noCardBtn.onclick = () => start(null, null, noCardBtn);
  const noCardNote = el('p', null, quiet);
  noCardNote.className = 'ts-hint';

  const gated = () => [...walletBtns, cardBtn, cardGo, noCardBtn];
  // Payments are gated on: age confirmed, waiver confirmed if visible, and a country selected.
  const confirmed = () =>
    ageCheck.checked &&
    (!waiverVisible || waiverCheck.checked) &&
    !!selectedCountry &&
    priceReady;

  function paint() {
    for (const [value, b] of Object.entries(choiceBtns)) {
      const on = value === interval;
      b.setAttribute('aria-checked', String(on));
      b.classList.toggle('on', on);
    }
    cardBtn.setAttribute('aria-expanded', String(cardOpen));
    cardPanel.hidden = !cardOpen;
    for (const r of cardPanel.querySelectorAll('[data-card]')) {
      const on = r.dataset.card === cardId;
      r.setAttribute('aria-checked', String(on));
      r.classList.toggle('on', on);
    }
    for (const [value, el2] of Object.entries(choicePriceEls)) el2.textContent = priceText(view, value);
    const termsNow = termsText({
      interval, price: priceText(view, interval), days: withDays, endIso: endDate(Date.now(), withDays),
    });
    // The line says what the chosen interval costs: when it changes it crossfades in (200ms).
    if (termsCopy.textContent && termsCopy.textContent !== termsNow) {
      termsCopy.classList.remove('ts-swap');
      void termsCopy.offsetWidth;
      termsCopy.classList.add('ts-swap');
    }
    termsCopy.textContent = termsNow;
    noCardNote.textContent = noCardText({days: noCardDays, endIso: endDate(Date.now(), noCardDays)});
    const ok = confirmed() && !busy;
    for (const b of gated()) b.disabled = !ok;
    cardPanel.setAttribute('aria-busy', String(busy));
  }
  ageCheck.onchange = paint;
  waiverCheck.onchange = paint;

  async function start(method, wallet, pressed) {
    if (!confirmed() || busy) return;
    busy = true;
    step.setAttribute('aria-busy', 'true');
    // Press and processing: the pressed button says Starting and every button is off (no double submit).
    const restore = pressed ? pressLabel(pressed, 'Starting') : () => {};
    paint();
    clearFeedback(errSlot);
    const body = {
      interval,
      ageConfirmed: true,
      ...(method ? {method} : {}),
      ...(ctx.offerCode ? {code: ctx.offerCode} : {}),
      ...(selectedCountry ? {buyerCountry: selectedCountry} : {}),
      ...(waiverVisible && waiverCheck.checked ? {withdrawalWaiver: true} : {}),
    };
    try {
      const res = await ctx.api('/v1/billing/trial', 'POST', body);
      // Done: the button says Started for a beat, then the confirmation takes its place.
      if (pressed) pressLabel(pressed, 'Started', true);
      await wait(reducedMotion() ? 0 : 360);
      step.removeAttribute('aria-busy');
      showStarted(res, interval);
    } catch (e) {
      busy = false;
      step.removeAttribute('aria-busy');
      restore();
      if (e.code === 'withdrawal-waiver-required') {
        // The payment method's country required the waiver even though the declared
        // country did not. Show the waiver box and let the buyer confirm.
        waiverVisible = true;
        paintWaiver();
      }
      paint();
      feedback(errSlot, e.code === 'payment-method-declined' ? declinedText(wallet) : e.message);
      // The message opens above the buttons and screen readers read it: focus moves to it. Choices are kept.
      focusResult(errSlot.querySelector('.feedback'));
    }
  }

  function showStarted(res, chosen) {
    const t = root.querySelector('.page-title');
    const method = describeMethod(res.paymentMethod);
    const text = startedText({endIso: res.trialEndsAt, price: priceText(view, chosen), method});
    if (t) t.textContent = text.title;
    if (eyebrow) eyebrow.textContent = 'For ' + (ctx.email || 'your account');
    step.replaceChildren();
    el('p', text.lead, step).className = 'ts-lead';
    el('p', text.next, step);
    el('p', 'Trial length: ' + daysText(res.trialDays) + '.', step).className = 'ts-hint';
    const go = el('button', 'Go to your plan', step);
    go.type = 'button';
    go.className = 'ts-btn ts-btn-primary';
    go.dataset.action = 'done';
    go.onclick = () => ctx.onDone();
    step.classList.add('ts-arrive');
    // Screen readers land on the result: focus moves to the headline (200ms fade in).
    focusResult(t);
  }

  paintWaiver();
  paint();
  return step;
}
