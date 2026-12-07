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
import {testMethodLabel} from './helpers.js';
import {
  WALLET_TEST_METHOD, WALLET_LABEL, TEST_CARDS, headline, trialDays, daysText, priceText, yearlySaving,
  endDate, walletsForDevice, termsText, noCardText, startedText, describeMethod, declinedText,
} from './trial-helpers.js';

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
    el('span', priceText(billing, value), b).className = 'ts-choice-price';
    b.onclick = () => { interval = value; paint(); };
    choiceBtns[value] = b;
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
  let waiverCheck = null;
  if (billing.requiresWithdrawalWaiver) {
    const wr = el('label', null, confirms);
    wr.className = 'check-row required-waiver';
    waiverCheck = el('input', null, wr);
    waiverCheck.type = 'checkbox';
    waiverCheck.name = 'waiver';
    el('span', 'I want Nekko Cloud Pro to start now and understand I lose my 14-day right of withdrawal.', wr);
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
    b.onclick = () => start(WALLET_TEST_METHOD[id], id);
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
  cardGo.onclick = () => start(cardId, null);

  // ---- Terms ----
  const terms = el('p', null, step);
  terms.className = 'trial-legal ts-terms';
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
  noCardBtn.onclick = () => start(null, null);
  const noCardNote = el('p', null, quiet);
  noCardNote.className = 'ts-hint';

  const gated = () => [...walletBtns, cardBtn, cardGo, noCardBtn];
  const confirmed = () => ageCheck.checked && (!waiverCheck || waiverCheck.checked);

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
    termsCopy.textContent = termsText({
      interval, price: priceText(billing, interval), days: withDays, endIso: endDate(Date.now(), withDays),
    });
    noCardNote.textContent = noCardText({days: noCardDays, endIso: endDate(Date.now(), noCardDays)});
    const ok = confirmed() && !busy;
    for (const b of gated()) b.disabled = !ok;
    cardPanel.setAttribute('aria-busy', String(busy));
  }
  ageCheck.onchange = paint;
  if (waiverCheck) waiverCheck.onchange = paint;

  async function start(method, wallet) {
    if (!confirmed() || busy) return;
    busy = true; paint();
    clearFeedback(errSlot);
    const body = {
      interval,
      ageConfirmed: true,
      ...(method ? {method} : {}),
      ...(ctx.offerCode ? {code: ctx.offerCode} : {}),
      ...(waiverCheck ? {withdrawalWaiver: true} : {}),
    };
    try {
      const res = await ctx.api('/v1/billing/trial', 'POST', body);
      showStarted(res, interval);
    } catch (e) {
      busy = false; paint();
      feedback(errSlot, e.code === 'payment-method-declined' ? declinedText(wallet) : e.message);
    }
  }

  function showStarted(res, chosen) {
    const t = root.querySelector('.page-title');
    const method = describeMethod(res.paymentMethod);
    const text = startedText({endIso: res.trialEndsAt, price: priceText(billing, chosen), method});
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
  }

  paint();
  return step;
}
