/**
 * nekkoagent.com/account
 * Plain JS account management pages: plan, billing, invoices, data rights, account closure.
 * No framework. Tokens from /ds/tokens.css. No external resources.
 */
import {api, signIn, signOut, getToken, getBase} from './session.js';
import {el, action, row, feedback, clearFeedback, successMsg} from './ui.js';
import {
  formatMoney, formatDate, daysUntil, intervalLabel, intervalPer,
  planDetailLine, derivePlanState, testMethodLabel, formatTaxRate,
} from './helpers.js';

const main = document.querySelector('main');
const nav = document.querySelector('nav');
let account = null;

// URL params
const params = new URLSearchParams(location.search);
const fromApp = params.get('from') === 'app';

// -------------------------------------------------------------------------
// Nav
// -------------------------------------------------------------------------
const NAV_SECTIONS = [
  {label: null, keys: ['overview']},
  {label: 'Billing', keys: ['plan', 'invoices', 'details']},
  {label: 'Privacy', keys: ['data', 'close']},
];
const NAV_TITLES = {
  overview: 'Overview',
  plan: 'Plan and billing',
  invoices: 'Invoices',
  details: 'Billing details',
  data: 'Data and consent',
  close: 'Close account',
};

function buildNav(activeKey) {
  nav.hidden = false;
  nav.replaceChildren();
  for (const {label, keys} of NAV_SECTIONS) {
    if (label) el('div', label, nav).className = 'nav-section';
    for (const k of keys) {
      const b = el('button', NAV_TITLES[k], nav);
      b.className = 'nav-item' + (k === activeKey ? ' on' : '');
      b.onclick = () => show(k);
    }
  }
  const so = el('button', 'Sign out', nav);
  so.className = 'nav-sign-out';
  so.onclick = async () => {
    so.disabled = true;
    try { await signOut(); login(); } catch (e) { so.disabled = false; }
  };
  // Link to the management console (staff tools: Organizations, cases, Hypergate setup).
  // /console is a separate page that is NOT redirected here.
  const cl = el('a', 'Management console', nav);
  cl.href = '/console';
  cl.className = 'nav-console-link';
}

// -------------------------------------------------------------------------
// Router
// -------------------------------------------------------------------------
let currentKey = null;

async function show(key) {
  currentKey = key;
  const section = document.createElement('section');
  main.replaceChildren(section);
  buildNav(key);

  if (fromApp && key === 'overview') {
    const b = el('div', 'Manage your Nekko Cloud subscription', section);
    b.className = 'from-app-banner';
  }

  // Page header
  el('p', account?.email ?? '', section).className = 'page-eyebrow';
  el('h1', NAV_TITLES[key], section).className = 'page-title';

  const active = () => section.isConnected;
  try {
    if (key === 'overview') await showOverview(section, active);
    else if (key === 'plan') await showPlan(section, active);
    else if (key === 'invoices') await showInvoices(section, active);
    else if (key === 'details') await showDetails(section, active);
    else if (key === 'data') await showData(section, active);
    else if (key === 'close') await showClose(section, active);
  } catch (e) {
    if (active()) {
      feedback(section, e.message);
      action(section, 'Retry', () => show(key), 'btn btn-secondary');
    }
  }
}

// -------------------------------------------------------------------------
// Overview
// -------------------------------------------------------------------------
async function showOverview(root, active) {
  const [billingData, sessionsData] = await Promise.allSettled([
    api('/v1/billing/account'),
    api('/v1/account/sessions'),
  ]);
  if (!active()) return;

  const billing = billingData.status === 'fulfilled' ? billingData.value : null;
  const billingOff = billingData.status === 'rejected' && billingData.reason?.status === 404;

  // Plan block
  const planState = derivePlanState(billing);
  const planBlock = el('div', null, root);
  planBlock.className = 'plan-block';

  const badge = el('span', null, planBlock);
  badge.className = 'plan-badge ' + (planState === 'free' ? 'free' : planState === 'trialing' || planState === 'trialing-no-card' ? 'trial' : planState === 'past-due' ? 'past-due' : 'pro');
  badge.textContent = planState === 'free' ? 'Free' : planState === 'trialing' || planState === 'trialing-no-card' ? 'Trial' : 'Pro';

  const planInfo = el('div', null, planBlock);
  planInfo.className = 'plan-info';
  el('div', planState === 'free' ? 'Nekko Agent (Free)' : 'Nekko Cloud Pro', planInfo).className = 'plan-name';
  el('div', planDetailLine(billing), planInfo).className = 'plan-detail';

  if (billing?.mode === 'simulated') {
    el('span', 'Test mode', planBlock).className = 'test-tag';
  }

  // Actions row
  const actionsDiv = el('div', null, root);
  actionsDiv.className = 'actions';
  if (!billingOff) {
    action(actionsDiv, 'Manage billing', () => show('plan'), 'btn btn-primary');
    action(actionsDiv, 'Invoices', () => show('invoices'), 'btn btn-secondary');
    if (billing?.interval === 'month' && planState === 'active') {
      action(actionsDiv, 'Switch to yearly', () => show('plan'), 'btn btn-ghost');
    } else if (billing?.interval === 'year' && planState === 'active') {
      action(actionsDiv, 'Switch to monthly', () => show('plan'), 'btn btn-ghost');
    }
  }

  el('div', null, root).className = 'rule';

  // Signed-in devices
  el('h2', 'Signed-in devices', root);
  const sessions = sessionsData.status === 'fulfilled' ? sessionsData.value : [];
  if (!sessions.length) {
    el('p', 'No active sessions found.', root).className = 'empty-state';
  } else {
    for (const s of sessions) {
      const r = el('div', null, root);
      r.className = 'row';
      const icon = el('div', null, r);
      icon.className = 'device-icon';
      icon.textContent = s.purpose === 'desktop' ? '💻' : '📱';
      const info = el('div', null, r);
      info.className = 'main';
      el('div', s.label || 'Signed-in device', info).className = 'row-title';
      el('div', 'Signed in ' + formatDate(s.createdAt) + (s.lastUsedAt ? ' · Last used ' + formatDate(s.lastUsedAt) : ''), info).className = 'row-detail';
      if (s.isCurrent) {
        el('span', 'Current', r).className = 'device-current';
      } else {
        const revBtn = el('button', 'Sign out', r);
        revBtn.className = 'btn btn-ghost';
        revBtn.style.fontSize = '12px';
        revBtn.onclick = async () => {
          revBtn.disabled = true;
          try {
            await api('/v1/account/sessions/' + s.id, 'DELETE');
            r.remove();
          } catch (e) {
            feedback(root, e.message);
            revBtn.disabled = false;
          }
        };
      }
    }
    if (sessions.some(s => !s.isCurrent)) {
      const revokeBtn = el('button', 'Sign out all other devices', root);
      revokeBtn.className = 'btn btn-ghost';
      revokeBtn.style.fontSize = '12px';
      revokeBtn.style.marginTop = '8px';
      revokeBtn.onclick = async () => {
        revokeBtn.disabled = true;
        try {
          await api('/v1/account/sessions/revoke-others', 'POST');
          revokeBtn.textContent = 'All other devices signed out.';
          setTimeout(() => show('overview'), 1500);
        } catch (e) {
          feedback(root, e.message);
          revokeBtn.disabled = false;
        }
      };
    }
  }
}

// -------------------------------------------------------------------------
// Plan and billing
// -------------------------------------------------------------------------
async function showPlan(root, active) {
  let billing;
  try {
    billing = await api('/v1/billing/account');
  } catch (e) {
    if (e.status === 404) {
      el('p', 'Billing is not available on this account yet.', root);
      return;
    }
    throw e;
  }
  if (!active()) return;

  if (billing.mode === 'simulated') {
    const tag = el('span', 'Test mode', root);
    tag.className = 'test-tag';
    tag.style.marginBottom = '16px';
    tag.style.display = 'inline-flex';
  }

  const state = derivePlanState(billing);

  if (state === 'free') {
    await showTrialStart(root, active, billing);
  } else if (state === 'trialing' || state === 'trialing-no-card') {
    await showTrialing(root, active, billing, state === 'trialing-no-card');
  } else if (state === 'active' || state === 'active-cancels') {
    await showActive(root, active, billing);
  } else if (state === 'past-due') {
    await showPastDue(root, active, billing);
  } else {
    el('p', 'Your subscription has ended. You are on the free plan.', root);
    await showTrialStart(root, active, billing);
  }
}

/** Retrieve any saved offer code from NekkoOffers in localStorage. */
function getSavedOfferCode() {
  try {
    if (typeof window.NekkoOffers?.load === 'function') {
      const saved = window.NekkoOffers.load(localStorage);
      return saved?.code ?? null;
    }
    // Fallback: check raw key
    const raw = localStorage.getItem('nekko_offer');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.code && parsed?.savedAt) {
        const age = Date.now() - new Date(parsed.savedAt).getTime();
        if (age < 30 * 24 * 60 * 60 * 1000) return parsed.code; // 30 days
      }
    }
  } catch { /* storage blocked */ }
  return null;
}

async function showTrialStart(root, active, billing) {
  el('p', 'Start a free trial of Nekko Cloud Pro. No card required.', root);

  const offerCode = getSavedOfferCode();
  if (offerCode) {
    const oc = el('div', null, root);
    oc.className = 'offer-callout';
    el('div', '🎁', oc).style.fontSize = '20px';
    const ot = el('div', null, oc);
    ot.className = 'offer-text';
    ot.textContent = 'Offer code saved: ' + offerCode;
  }

  const box = el('div', null, root);
  box.className = 'trial-box';

  if (billing.prices) {
    const price = el('div', null, box);
    price.className = 'trial-price';
    // Prefer display prices (tax-inclusive for EU/UK consumers) over raw catalog prices.
    const monthlyDisplay = billing.display?.monthly;
    const yearlyDisplay = billing.display?.yearly;
    const monthlyAmt = monthlyDisplay ? monthlyDisplay.amountMinor : billing.prices.monthly;
    const monthlyCurrency = monthlyDisplay ? monthlyDisplay.currency : billing.prices.currency;
    const monthlyLabel = monthlyDisplay?.taxLabel ? ' ' + monthlyDisplay.taxLabel : '';
    price.textContent = formatMoney(monthlyAmt, monthlyCurrency) + monthlyLabel + ' / month after trial';
    price.dataset.testid = 'billing-price-display';
    if (billing.prices.yearly) {
      const yearly = el('div', null, box);
      yearly.className = 'trial-detail';
      const yearlyAmt = yearlyDisplay ? yearlyDisplay.amountMinor : billing.prices.yearly;
      const yearlyCurrency = yearlyDisplay ? yearlyDisplay.currency : billing.prices.currency;
      const yearlyLabel = yearlyDisplay?.taxLabel ? ' ' + yearlyDisplay.taxLabel : '';
      yearly.textContent = 'Or ' + formatMoney(yearlyAmt, yearlyCurrency) + yearlyLabel + ' / year (save ' +
        Math.round(100 - ((billing.prices.yearly / (billing.prices.monthly * 12)) * 100)) + '%)';
    }
  }

  const ageRow = el('label', null, box);
  ageRow.className = 'check-row';
  const ageCheck = el('input', null, ageRow);
  ageCheck.type = 'checkbox';
  el('span', 'I confirm I am 18 or older.', ageRow);

  let waiverCheck = null;
  if (billing.requiresWithdrawalWaiver) {
    const wr = el('label', null, box);
    wr.className = 'check-row required-waiver';
    waiverCheck = el('input', null, wr);
    waiverCheck.type = 'checkbox';
    el('span', 'I want Nekko Cloud Pro to start now and understand I lose my 14-day right of withdrawal.', wr);
  }

  const legal = el('div', null, box);
  legal.className = 'trial-legal';
  legal.innerHTML = 'Your subscription renews monthly until cancelled. Cancel any time before the trial ends at no charge. ' +
    'By starting you agree to the <a href="/subscription-terms">Subscription terms</a> and <a href="/privacy">Privacy policy</a>.';

  const startBtn = action(box, 'Start free trial', async () => {
    if (!ageCheck.checked) { feedback(box, 'Please confirm you are 18 or older.'); return; }
    if (waiverCheck && !waiverCheck.checked) { feedback(box, 'Please accept the withdrawal waiver to continue.'); return; }
    clearFeedback(box);
    const body = {
      ageConfirmed: true,
      ...(offerCode ? {offerCode} : {}),
      ...(waiverCheck ? {withdrawalWaiver: true} : {}),
    };
    await api('/v1/billing/trial', 'POST', body);
    show('plan');
  }, 'btn btn-primary');
  startBtn.style.marginTop = '12px';
}

/**
 * Renders the statutory withdrawal section for EU/EEA/GB consumers within the
 * 14-day window (Directive (EU) 2023/2673).
 * Shows a clearly labelled button, then a 2-step confirmation dialog.
 * Only called when billing.withdrawal.eligible === true.
 */
function showWithdrawSection(root, billing) {
  if (!billing.withdrawal?.eligible) return;

  el('div', null, root).className = 'rule';

  const section = el('div', null, root);
  section.className = 'withdraw-section';
  section.dataset.testid = 'withdraw-section';

  const heading = el('h2', 'Right of withdrawal', section);
  void heading;

  const until = billing.withdrawal.until ? formatDate(billing.withdrawal.until) : null;
  const infoText = until
    ? 'You may withdraw from your subscription contract without reason until ' + until + '.'
    : 'You may withdraw from your subscription contract without reason within the statutory period.';

  el('p', infoText, section).className = 'withdraw-info';

  const btn = el('button', 'Withdraw from contract here', section);
  btn.className = 'btn btn-ghost withdraw-btn';
  btn.dataset.testid = 'withdraw-btn';

  btn.onclick = () => {
    btn.remove();
    const confirmBox = el('div', null, section);
    confirmBox.className = 'confirm-box withdraw-confirm';

    el('p', 'Are you sure you want to withdraw from your contract? This will cancel your subscription immediately.', confirmBox);

    const actRow = el('div', null, confirmBox);
    actRow.className = 'actions';

    const confirmBtn = action(actRow, 'Yes, withdraw from contract', async () => {
      confirmBtn.disabled = true;
      try {
        await api('/v1/billing/withdraw', 'POST');
        confirmBox.replaceChildren();
        el('p', 'Your contract has been withdrawn. You will receive a confirmation by email.', confirmBox).className = 'withdraw-done';
        setTimeout(() => show('plan'), 2500);
      } catch (e) {
        feedback(confirmBox, e.message ?? 'Could not process withdrawal. Please contact support.');
        confirmBtn.disabled = false;
      }
    }, 'btn btn-danger');

    action(actRow, 'Cancel', () => {
      confirmBox.remove();
      section.appendChild(btn);
    }, 'btn btn-ghost');
  };
}

async function showTrialing(root, active, billing, noCard) {
  const daysLeft = daysUntil(billing.trialEndsAt);
  const planBlock = el('div', null, root);
  planBlock.className = 'plan-block';
  el('span', 'Trial', planBlock).className = 'plan-badge trial';
  const info = el('div', null, planBlock);
  info.className = 'plan-info';
  el('div', 'Nekko Cloud Pro', info).className = 'plan-name';
  el('div', daysLeft + ' remaining · Trial ends ' + formatDate(billing.trialEndsAt), info).className = 'plan-detail';
  if (billing.mode === 'simulated') el('span', 'Test mode', planBlock).className = 'test-tag';

  if (noCard) {
    const b = el('div', null, root);
    b.className = 'banner info';
    el('div', 'No payment method on file', b).className = 'banner-title';
    el('div', 'Your trial will end on ' + formatDate(billing.trialEndsAt) + '. Add a card to continue automatically.', b).className = 'banner-text';
  }

  if (billing.earlyCardBonusAvailable && billing.earlyCardBonusDays > 0) {
    const bonus = el('div', null, root);
    bonus.className = 'banner success';
    const bonusDays = billing.earlyCardBonusDays;
    el('div', 'Get ' + bonusDays + ' bonus day' + (bonusDays === 1 ? '' : 's'), bonus).className = 'banner-title';
    el('div', 'Add a payment method now to extend your trial by ' + bonusDays + (bonusDays === 1 ? ' day' : ' days') + '.', bonus).className = 'banner-text';
  }

  if (billing.upcomingInvoice) {
    const ui = billing.upcomingInvoice;
    const upcoming = el('div', null, root);
    upcoming.className = 'upcoming-invoice';
    // Show consumer-facing display price when available (EU Price Indication Directive).
    const displayMonthly = billing.display?.monthly;
    if (displayMonthly?.taxLabel) {
      const taxNote = el('div', null, root);
      taxNote.className = 'price-tax-note';
      taxNote.dataset.testid = 'billing-price-display';
      taxNote.textContent = formatMoney(displayMonthly.amountMinor, displayMonthly.currency) + ' / month ' + displayMonthly.taxLabel;
    }
    upcoming.innerHTML = 'First charge: <strong>' + formatMoney(ui.totalMinor, ui.currency) + '</strong> on ' + formatDate(ui.date);
  }

  const actDiv = el('div', null, root);
  actDiv.className = 'actions';

  if (noCard) {
    action(actDiv, 'Add payment method', () => showAddPaymentMethod(root, active, billing, true), 'btn btn-primary');
  } else {
    action(actDiv, 'Update payment method', () => showAddPaymentMethod(root, active, billing, false), 'btn btn-secondary');
  }

  action(actDiv, 'Cancel trial', () => showCancelConfirm(root, active, 'trial'), 'btn btn-ghost');

  showWithdrawSection(root, billing);
}

async function showActive(root, active, billing) {
  const state = derivePlanState(billing);

  const planBlock = el('div', null, root);
  planBlock.className = 'plan-block';
  el('span', 'Pro', planBlock).className = 'plan-badge pro';
  const info = el('div', null, planBlock);
  info.className = 'plan-info';
  el('div', 'Nekko Cloud Pro', info).className = 'plan-name';
  // Show inclusive price label alongside interval detail for EU/UK consumers.
  let detailLine = planDetailLine(billing);
  const displayInterval = billing.interval === 'month' ? billing.display?.monthly : billing.display?.yearly;
  if (displayInterval?.taxLabel) {
    detailLine += ' · ' + formatMoney(displayInterval.amountMinor, displayInterval.currency) + ' ' + displayInterval.taxLabel;
  }
  const detailEl = el('div', detailLine, info);
  detailEl.className = 'plan-detail';
  if (displayInterval?.taxLabel) detailEl.dataset.testid = 'billing-price-display';
  if (billing.mode === 'simulated') el('span', 'Test mode', planBlock).className = 'test-tag';

  if (state === 'active-cancels') {
    const b = el('div', null, root);
    b.className = 'banner warning';
    el('div', 'Subscription cancels ' + formatDate(billing.currentPeriodEnd), b).className = 'banner-title';
    el('div', 'Your access continues until then. Resume any time.', b).className = 'banner-text';
  }

  if (billing.upcomingInvoice && state === 'active') {
    const ui = billing.upcomingInvoice;
    const upcoming = el('div', null, root);
    upcoming.className = 'upcoming-invoice';
    upcoming.innerHTML = 'Next charge: <strong>' + formatMoney(ui.totalMinor, ui.currency) + '</strong> on ' + formatDate(ui.date);
  }

  const actDiv = el('div', null, root);
  actDiv.className = 'actions';

  if (state === 'active-cancels') {
    action(actDiv, 'Resume subscription', async () => {
      await api('/v1/billing/resume', 'POST');
      show('plan');
    }, 'btn btn-primary');
  } else {
    // Interval switch
    const otherInterval = billing.interval === 'month' ? 'year' : 'month';
    const switchLabel = billing.interval === 'month' ? 'Switch to yearly' : 'Switch to monthly';
    action(actDiv, switchLabel, () => showChangePlan(root, active, billing, 'pro', otherInterval), 'btn btn-secondary');

    action(actDiv, 'Cancel subscription', () => showCancelConfirm(root, active, 'subscription'), 'btn btn-ghost');
  }

  showWithdrawSection(root, billing);

  el('div', null, root).className = 'rule';
  el('h2', 'Payment method', root);

  if (billing.paymentMethod) {
    const pmRow = el('div', null, root);
    pmRow.className = 'pm-block';
    el('span', billing.paymentMethod.brand, pmRow).className = 'pm-brand';
    el('span', '···· ' + billing.paymentMethod.last4, pmRow).className = 'pm-last4';
    el('span', billing.paymentMethod.expMonth + '/' + billing.paymentMethod.expYear, pmRow).className = 'pm-exp';
  } else {
    el('p', 'No payment method on file.', root);
  }

  const pmActions = el('div', null, root);
  pmActions.className = 'actions';
  action(pmActions, 'Update payment method', () => showAddPaymentMethod(root, active, billing, false), 'btn btn-secondary');
}

async function showPastDue(root, active, billing) {
  const b = el('div', null, root);
  b.className = 'banner danger';
  el('div', 'Payment failed', b).className = 'banner-title';
  el('div', 'We could not charge your card. Update your payment method to keep Pro access.', b).className = 'banner-text';

  if (billing.paymentMethod) {
    const pmRow = el('div', null, root);
    pmRow.className = 'pm-block';
    el('span', billing.paymentMethod.brand, pmRow).className = 'pm-brand';
    el('span', '···· ' + billing.paymentMethod.last4, pmRow).className = 'pm-last4';
  }

  const actDiv = el('div', null, root);
  actDiv.className = 'actions';
  action(actDiv, 'Update payment method', () => showAddPaymentMethod(root, active, billing, false), 'btn btn-primary');
}

function showAddPaymentMethod(root, active, billing, isFirst) {
  const box = el('div', null, root);
  box.className = 'confirm-box';
  el('h3', isFirst ? 'Add payment method' : 'Update payment method', box);

  if (billing.mode === 'simulated') {
    el('p', 'This is test mode. Select a test card below. No real charges are made.', box);
    const sel = el('select', null, box);
    sel.className = 'field-input';
    for (const id of ['visa-success', 'mastercard-success', 'amex-success', 'visa-declines']) {
      el('option', testMethodLabel(id), sel).value = id;
    }
    sel.style.marginBottom = '10px';

    const addBtn = action(box, 'Add card', async () => {
      const testMethod = sel.value;
      await api('/v1/billing/payment-method', 'POST', {testMethod});
      successMsg(box, 'Payment method added.');
      setTimeout(() => show('plan'), 1200);
    }, 'btn btn-primary');
    void addBtn;

    action(box, 'Cancel', () => box.remove(), 'btn btn-ghost');
  } else {
    // Stripe mode: redirect to hosted page
    el('p', 'You will be redirected to our payment provider to update your card securely.', box);
    action(box, 'Continue to payment', async () => {
      const {url} = await api('/v1/billing/portal', 'POST');
      const dest = new URL(url);
      if (dest.protocol !== 'https:' || !['billing.stripe.com', 'checkout.stripe.com'].includes(dest.hostname))
        throw new Error('Billing destination is unavailable.');
      location.assign(dest.href);
    }, 'btn btn-primary');
    action(box, 'Cancel', () => box.remove(), 'btn btn-ghost');
  }
}

async function showChangePlan(root, active, billing, toPlan, toInterval) {
  const preview = await api('/v1/billing/change/preview', 'POST', {plan: toPlan, interval: toInterval});
  if (!active()) return;

  const box = el('div', null, root);
  box.className = 'confirm-box';
  el('h3', 'Change to ' + intervalLabel(toInterval) + ' billing', box);

  const cp = el('div', null, box);
  cp.className = 'change-preview';
  if (preview.proratedCreditMinor > 0) {
    const r = el('div', null, cp);
    r.className = 'preview-row';
    el('span', 'Credit for unused time', r);
    el('strong', formatMoney(preview.proratedCreditMinor, preview.currency), r);
  }
  if (preview.immediateChargeMinor > 0) {
    const r = el('div', null, cp);
    r.className = 'preview-row';
    el('span', 'Charged now', r);
    el('strong', formatMoney(preview.immediateChargeMinor, preview.currency), r);
  }
  if (preview.effectiveAt) {
    const r = el('div', null, cp);
    r.className = 'preview-row';
    el('span', 'Takes effect', r);
    el('strong', formatDate(preview.effectiveAt), r);
  }
  if (preview.note) {
    el('div', preview.note, cp).className = 'preview-note';
  }

  let waiverCheck = null;
  if (billing.requiresWithdrawalWaiver) {
    const wr = el('label', null, box);
    wr.className = 'check-row required-waiver';
    waiverCheck = el('input', null, wr);
    waiverCheck.type = 'checkbox';
    el('span', 'I want Nekko Cloud Pro to start now and understand I lose my 14-day right of withdrawal.', wr);
  }

  const actDiv = el('div', null, box);
  actDiv.className = 'actions';
  action(actDiv, 'Confirm change', async () => {
    if (waiverCheck && !waiverCheck.checked) { feedback(box, 'Please accept the withdrawal waiver.'); return; }
    clearFeedback(box);
    await api('/v1/billing/change', 'POST', {
      plan: toPlan, interval: toInterval,
      ...(waiverCheck ? {withdrawalWaiver: true} : {}),
    });
    show('plan');
  }, 'btn btn-primary');
  action(actDiv, 'Cancel', () => box.remove(), 'btn btn-ghost');
}

function showCancelConfirm(root, active, kind) {
  const box = el('div', null, root);
  box.className = 'confirm-box';
  el('h3', kind === 'trial' ? 'Cancel trial' : 'Cancel subscription', box);
  el('p', kind === 'trial'
    ? 'Your trial will end immediately and your account will move to the free plan.'
    : 'Your Pro access continues until ' + 'the end of your billing period. You will not be charged again.', box);

  const reasonLabel = el('label', null, box);
  el('span', 'Reason (optional)', reasonLabel).style.fontSize = '12px';
  const reasonInput = el('textarea', null, reasonLabel);
  reasonInput.className = 'field-input';
  reasonInput.style.width = '100%';
  reasonInput.style.marginTop = '4px';
  reasonInput.maxLength = 500;
  reasonInput.placeholder = 'Help us improve (optional)';

  const actDiv = el('div', null, box);
  actDiv.className = 'actions';
  action(actDiv, kind === 'trial' ? 'Cancel trial' : 'Cancel subscription', async () => {
    const reason = reasonInput.value.trim() || undefined;
    await api('/v1/billing/cancel', 'POST', reason ? {reason} : {});
    box.remove();
    show('plan');
  }, 'btn btn-danger');
  action(actDiv, 'Keep subscription', () => box.remove(), 'btn btn-ghost');
}

// -------------------------------------------------------------------------
// Invoices
// -------------------------------------------------------------------------
async function showInvoices(root, active) {
  let invoices;
  try {
    invoices = await api('/v1/billing/invoices');
  } catch (e) {
    if (e.status === 404) { el('p', 'Billing is not available on this account.', root); return; }
    throw e;
  }
  if (!active()) return;

  if (!invoices.length) {
    el('p', 'No invoices yet.', root).className = 'empty-state';
    return;
  }

  const list = el('ul', null, root);
  list.className = 'invoice-list';

  for (const inv of invoices) {
    const li = el('li', null, list);

    el('span', inv.number || 'Draft', li).className = 'inv-num';
    el('span', formatDate(inv.paidAt || inv.createdAt), li).className = 'inv-date';
    el('span', formatMoney(inv.totalMinor, inv.currency), li).className = 'inv-amount';
    const statusEl = el('span', inv.status.charAt(0).toUpperCase() + inv.status.slice(1), li);
    statusEl.className = 'inv-status ' + inv.status;

    const invActions = el('div', null, li);
    invActions.className = 'inv-actions';

    // View button
    const viewBtn = el('button', 'View', invActions);
    viewBtn.className = 'inv-btn';
    viewBtn.onclick = async () => {
      viewBtn.disabled = true;
      try {
        const {url} = await api('/v1/billing/invoices/' + inv.id + '/link', 'POST');
        window.open(url, '_blank', 'noopener,noreferrer');
      } catch (e) {
        feedback(root, e.message);
      } finally {
        viewBtn.disabled = false;
      }
    };

    // Download button: fetch with auth token then trigger a blob download
    const dlBtn = el('button', 'PDF', invActions);
    dlBtn.className = 'inv-btn';
    dlBtn.onclick = async () => {
      dlBtn.disabled = true;
      try {
        const res = await fetch(getBase() + '/v1/billing/invoices/' + inv.id + '/download', {
          method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error',
          headers: getToken() ? {Authorization: 'Bearer ' + getToken()} : {},
        });
        if (!res.ok) throw new Error('Could not download invoice.');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'invoice-' + (inv.number || inv.id) + '.pdf';
        a.click();
        URL.revokeObjectURL(url);
      } catch (e) {
        feedback(root, e.message);
      } finally {
        dlBtn.disabled = false;
      }
    };
  }
}

// -------------------------------------------------------------------------
// Billing details
// -------------------------------------------------------------------------
async function showDetails(root, active) {
  let billing;
  try {
    billing = await api('/v1/billing/account');
  } catch (e) {
    if (e.status === 404) { el('p', 'Billing is not available on this account.', root); return; }
    throw e;
  }
  if (!active()) return;

  const d = billing.billingDetails || {};

  el('p', 'These details appear on your invoices.', root);

  const grid = el('div', null, root);
  grid.className = 'field-grid';

  function field(label, name, value, placeholder, type) {
    const g = el('div', null, grid);
    g.className = 'field-group';
    el('label', label, g).className = 'field-label';
    const inp = el('input', null, g);
    inp.className = 'field-input';
    inp.type = type || 'text';
    inp.name = name;
    inp.value = value || '';
    inp.placeholder = placeholder || '';
    if (type === 'email') inp.maxLength = 254;
    else inp.maxLength = 200;
    return inp;
  }

  const nameInp = field('Invoice name', 'invoiceName', d.invoiceName, 'Full name or company name');
  const emailInp = field('Invoice email', 'invoiceEmail', d.invoiceEmail || account?.email, 'billing@example.com', 'email');

  // Company toggle
  const toggleRow = el('div', null, root);
  toggleRow.className = 'toggle-row';
  const toggleInfo = el('div', null, toggleRow);
  toggleInfo.className = 'toggle-info';
  el('div', 'Buying for a company', toggleInfo).className = 'toggle-title';
  el('div', 'Show company name and tax ID on invoices', toggleInfo).className = 'toggle-detail';
  const sw = el('label', null, toggleRow);
  sw.className = 'switch';
  const swInp = el('input', null, sw);
  swInp.type = 'checkbox';
  swInp.checked = d.isCompany || false;
  el('span', null, sw).className = 'switch-track';

  const companyFields = el('div', null, root);
  companyFields.style.display = d.isCompany ? '' : 'none';

  function companyField(label, name, val) {
    const g = el('div', null, companyFields);
    g.className = 'field-group';
    el('label', label, g).className = 'field-label';
    const inp = el('input', null, g);
    inp.className = 'field-input';
    inp.name = name;
    inp.value = val || '';
    return inp;
  }

  const companyInp = companyField('Company legal name', 'companyName', d.companyName);

  const taxRow = el('div', null, companyFields);
  taxRow.className = 'field-row';
  const taxTypeGrp = el('div', null, taxRow);
  taxTypeGrp.className = 'field-group';
  el('label', 'Tax ID type', taxTypeGrp).className = 'field-label';
  const taxTypeSel = el('select', null, taxTypeGrp);
  taxTypeSel.className = 'field-input';
  for (const [val, lbl] of [['', 'None'], ['eu_vat', 'EU VAT'], ['gb_vat', 'UK VAT'], ['au_gst', 'AU GST'], ['ca_gst', 'CA GST'], ['us_ein', 'US EIN'], ['other', 'Other']]) {
    const opt = el('option', lbl, taxTypeSel);
    opt.value = val;
    if (val === (d.taxIdType || '')) opt.selected = true;
  }
  const taxValGrp = el('div', null, taxRow);
  taxValGrp.className = 'field-group';
  el('label', 'Tax ID value', taxValGrp).className = 'field-label';
  const taxValInp = el('input', null, taxValGrp);
  taxValInp.className = 'field-input';
  taxValInp.value = d.taxIdValue || '';
  taxValInp.placeholder = 'e.g. NL000000000B01';

  swInp.onchange = () => { companyFields.style.display = swInp.checked ? '' : 'none'; };

  el('h2', 'Address', root);
  const addrGrid = el('div', null, root);
  addrGrid.className = 'field-grid';

  function addrField(label, name, val, wide) {
    const g = el('div', null, addrGrid);
    g.className = 'field-group' + (wide ? '' : '');
    el('label', label, g).className = 'field-label';
    const inp = el('input', null, g);
    inp.className = 'field-input';
    inp.name = name;
    inp.value = val || '';
    return inp;
  }

  const line1Inp = addrField('Address line 1', 'addressLine1', d.addressLine1);
  const line2Inp = addrField('Address line 2 (optional)', 'addressLine2', d.addressLine2);

  const cityRegRow = el('div', null, addrGrid);
  cityRegRow.className = 'field-row';
  const cityG = el('div', null, cityRegRow);
  cityG.className = 'field-group';
  el('label', 'City', cityG).className = 'field-label';
  const cityInp = el('input', null, cityG);
  cityInp.className = 'field-input';
  cityInp.value = d.addressCity || '';

  const postalG = el('div', null, cityRegRow);
  postalG.className = 'field-group';
  el('label', 'Postal / ZIP', postalG).className = 'field-label';
  const postalInp = el('input', null, postalG);
  postalInp.className = 'field-input';
  postalInp.value = d.addressPostal || '';

  const countryG = el('div', null, addrGrid);
  countryG.className = 'field-group';
  el('label', 'Country', countryG).className = 'field-label';
  const countrySel = el('select', null, countryG);
  countrySel.className = 'field-input';
  const countries = [
    ['', 'Select country'], ['AU', 'Australia'], ['AT', 'Austria'], ['BE', 'Belgium'], ['BR', 'Brazil'],
    ['CA', 'Canada'], ['CN', 'China'], ['HR', 'Croatia'], ['CY', 'Cyprus'], ['CZ', 'Czech Republic'],
    ['DK', 'Denmark'], ['EE', 'Estonia'], ['FI', 'Finland'], ['FR', 'France'], ['DE', 'Germany'],
    ['GR', 'Greece'], ['HU', 'Hungary'], ['IS', 'Iceland'], ['IN', 'India'], ['IE', 'Ireland'],
    ['IT', 'Italy'], ['JP', 'Japan'], ['LV', 'Latvia'], ['LI', 'Liechtenstein'], ['LT', 'Lithuania'],
    ['LU', 'Luxembourg'], ['MT', 'Malta'], ['MX', 'Mexico'], ['NL', 'Netherlands'], ['NZ', 'New Zealand'],
    ['NO', 'Norway'], ['PL', 'Poland'], ['PT', 'Portugal'], ['RO', 'Romania'], ['SG', 'Singapore'],
    ['SK', 'Slovakia'], ['SI', 'Slovenia'], ['ES', 'Spain'], ['SE', 'Sweden'], ['CH', 'Switzerland'],
    ['GB', 'United Kingdom'], ['US', 'United States'], ['OTHER', 'Other'],
  ];
  for (const [val, lbl] of countries) {
    const opt = el('option', lbl, countrySel);
    opt.value = val;
    if (val === (d.addressCountry || '')) opt.selected = true;
  }

  const saveActDiv = el('div', null, root);
  saveActDiv.className = 'actions';
  action(saveActDiv, 'Save', async () => {
    clearFeedback(root);
    const body = {
      invoiceName: nameInp.value.trim() || null,
      invoiceEmail: emailInp.value.trim() || null,
      isCompany: swInp.checked,
      companyName: swInp.checked ? (companyInp.value.trim() || null) : null,
      taxIdType: swInp.checked ? (taxTypeSel.value || null) : null,
      taxIdValue: swInp.checked ? (taxValInp.value.trim() || null) : null,
      addressLine1: line1Inp.value.trim() || null,
      addressLine2: line2Inp.value.trim() || null,
      addressCity: cityInp.value.trim() || null,
      addressPostal: postalInp.value.trim() || null,
      addressCountry: countrySel.value || null,
    };
    await api('/v1/billing/details', 'PUT', body);
    successMsg(saveActDiv, 'Billing details saved.');
  }, 'btn btn-primary');
}

// -------------------------------------------------------------------------
// Data and consent
// -------------------------------------------------------------------------
async function showData(root, active) {
  const [profileData, sessionsData] = await Promise.allSettled([
    api('/v1/account/profile'),
    api('/v1/account/sessions'),
  ]);
  if (!active()) return;

  const profile = profileData.status === 'fulfilled' ? profileData.value : {};

  el('h2', 'Download your data', root);
  el('p', 'Download a copy of everything we hold about your account: sessions, billing history, usage and consent records.', root);

  const exportBtn = el('button', 'Download my data', root);
  exportBtn.className = 'btn btn-secondary';
  exportBtn.onclick = async () => {
    exportBtn.disabled = true;
    try {
      // Trigger download: use a temporary anchor with the token header approach
      // The API returns JSON with Content-Disposition attachment
      const base = typeof getBase === 'function' ? getBase() : 'https://nekko-agent-api.fly.dev';
      const tok = typeof getToken === 'function' ? getToken() : '';
      const res = await fetch(base + '/v1/account/export', {
        method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error',
        headers: tok ? {Authorization: 'Bearer ' + tok} : {},
      });
      if (!res.ok) throw new Error('Export failed. Try again in a moment.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'nekko-account-export.json';
      a.click();
      URL.revokeObjectURL(url);
      successMsg(root, 'Download started.');
    } catch (e) {
      feedback(root, e.message);
    } finally {
      exportBtn.disabled = false;
    }
  };

  el('div', null, root).className = 'rule';
  el('h2', 'Email preferences', root);

  function makeToggle(title, detail, checked, onChange) {
    const tr = el('div', null, root);
    tr.className = 'toggle-row';
    const info = el('div', null, tr);
    info.className = 'toggle-info';
    el('div', title, info).className = 'toggle-title';
    el('div', detail, info).className = 'toggle-detail';
    const sw = el('label', null, tr);
    sw.className = 'switch';
    const inp = el('input', null, sw);
    inp.type = 'checkbox';
    inp.checked = checked;
    el('span', null, sw).className = 'switch-track';
    inp.onchange = () => onChange(inp.checked);
    return inp;
  }

  let saving = false;
  const savePrefs = async (key, value) => {
    if (saving) return;
    saving = true;
    try {
      await api('/v1/account/profile', 'PUT', {[key]: value});
    } catch (e) {
      feedback(root, e.message);
    } finally {
      saving = false;
    }
  };

  makeToggle(
    'Marketing updates',
    'Product news, special offers and tips.',
    profile.marketingConsent ?? false,
    v => savePrefs('marketingConsent', v)
  );
  makeToggle(
    'Product announcements',
    'Release notes and new feature announcements.',
    profile.productUpdatesConsent ?? true,
    v => savePrefs('productUpdatesConsent', v)
  );

  el('div', null, root).className = 'rule';
  el('h2', 'Signed-in devices', root);

  const sessions = sessionsData.status === 'fulfilled' ? sessionsData.value : [];
  if (!sessions.length) {
    el('p', 'No active sessions.', root).className = 'empty-state';
  } else {
    for (const s of sessions) {
      const r = el('div', null, root);
      r.className = 'row';
      const icon = el('div', null, r);
      icon.className = 'device-icon';
      icon.textContent = s.purpose === 'desktop' ? '💻' : '📱';
      const info = el('div', null, r);
      info.className = 'main';
      el('div', s.label || 'Signed-in device', info).className = 'row-title';
      el('div', 'Signed in ' + formatDate(s.createdAt) + (s.lastUsedAt ? ' · Last active ' + formatDate(s.lastUsedAt) : ''), info).className = 'row-detail';
      if (s.isCurrent) {
        el('span', 'Current', r).className = 'device-current';
      } else {
        const revBtn = el('button', 'Sign out', r);
        revBtn.className = 'btn btn-ghost';
        revBtn.style.fontSize = '12px';
        revBtn.onclick = async () => {
          revBtn.disabled = true;
          try { await api('/v1/account/sessions/' + s.id, 'DELETE'); r.remove(); }
          catch (e) { feedback(root, e.message); revBtn.disabled = false; }
        };
      }
    }
    if (sessions.some(s => !s.isCurrent)) {
      const rBtn = el('button', 'Sign out all other devices', root);
      rBtn.className = 'btn btn-ghost';
      rBtn.style.fontSize = '12px';
      rBtn.style.marginTop = '8px';
      rBtn.onclick = async () => {
        rBtn.disabled = true;
        try { await api('/v1/account/sessions/revoke-others', 'POST'); show('data'); }
        catch (e) { feedback(root, e.message); rBtn.disabled = false; }
      };
    }
  }
}

// -------------------------------------------------------------------------
// Close account
// -------------------------------------------------------------------------
async function showClose(root, active) {
  // id="close" anchor enables /account#close to reach here from the Play Store data safety form
  root.id = 'close';

  let profile;
  try {
    profile = await api('/v1/account/profile');
  } catch (e) {
    profile = {};
  }
  if (!active()) return;

  if (profile.deleteAt) {
    // Account already in grace period
    const b = el('div', null, root);
    b.className = 'banner warning';
    el('div', 'Your account is scheduled to close on ' + formatDate(profile.deleteAt), b).className = 'banner-title';
    el('div', 'All your data will be permanently deleted. Sign in again before that date to cancel.', b).className = 'banner-text';

    const actDiv = el('div', null, root);
    actDiv.className = 'actions';
    action(actDiv, 'Cancel closure', async () => {
      await api('/v1/account/closure/cancel', 'POST');
      show('close');
    }, 'btn btn-primary');
    action(actDiv, 'Delete account now', () => showDeleteNow(root, active), 'btn btn-danger');
    return;
  }

  el('p', 'Closing your account stops billing immediately and schedules your data for deletion after a 14-day grace period. You can reopen your account by signing in again within those 14 days.', root);

  const list = el('ul', null, root);
  for (const item of [
    'Your Pro subscription is cancelled immediately with no further charges.',
    'You are signed out on all devices.',
    'All your data is deleted 14 days after you close.',
    'Invoices are kept for tax compliance.',
    'Sign in within 14 days to cancel and reopen your account.',
  ]) {
    el('li', item, list);
  }

  const closeBtn = el('button', 'Close my account', root);
  closeBtn.className = 'btn btn-danger';
  closeBtn.style.marginTop = '16px';
  closeBtn.onclick = () => showCloseConfirm(root, active);
}

function showCloseConfirm(root, active) {
  const existing = root.querySelector('.confirm-box');
  existing?.remove();

  const box = el('div', null, root);
  box.className = 'confirm-box';
  el('h3', 'Close your account?', box);
  el('p', 'This starts the 14-day closure window. You can sign in again to cancel.', box);

  const reasonLabel = el('label', null, box);
  el('span', 'Why are you leaving? (optional)', reasonLabel).style.fontSize = '12px';
  const reasonInput = el('textarea', null, reasonLabel);
  reasonInput.className = 'field-input';
  reasonInput.style.width = '100%';
  reasonInput.style.marginTop = '4px';
  reasonInput.maxLength = 500;
  reasonInput.placeholder = 'Help us improve (optional)';

  const actDiv = el('div', null, box);
  actDiv.className = 'actions';
  action(actDiv, 'Close account', async () => {
    const reason = reasonInput.value.trim() || undefined;
    await api('/v1/account/closure', 'POST', reason ? {reason} : {});
    await signOut();
    login();
  }, 'btn btn-danger');
  action(actDiv, 'Keep my account', () => box.remove(), 'btn btn-ghost');
}

function showDeleteNow(root, active) {
  const existing = root.querySelector('.confirm-box.delete-now');
  existing?.remove();

  const box = el('div', null, root);
  box.className = 'confirm-box delete-now';
  el('h3', 'Permanently delete your account?', box);
  el('p', 'This cannot be undone. All your data is deleted immediately. Invoices are kept for tax law.', box);

  const actDiv = el('div', null, box);
  actDiv.className = 'actions';
  action(actDiv, 'Delete now, permanently', async () => {
    await api('/v1/account', 'DELETE');
    await signOut();
    login();
  }, 'btn btn-danger');
  action(actDiv, 'Cancel', () => box.remove(), 'btn btn-ghost');
}

// -------------------------------------------------------------------------
// Auth
// -------------------------------------------------------------------------

/** Show the Coming soon waitlist form. When prefillEmail is set (from a 403 account-not-available),
 * the email field is pre-filled. A "Beta tester? Sign in" link lets existing accounts bypass it. */
function showComingSoon(prefillEmail) {
  nav.hidden = true;
  nav.replaceChildren();
  main.replaceChildren();
  account = null;

  const root = main;
  const wrap = el('div', null, root);
  wrap.className = 'coming-soon-wrap';

  const mark = el('div', null, wrap);
  mark.className = 'coming-soon-mark';
  mark.setAttribute('aria-label', 'Nekko Cloud');

  el('h1', 'Nekko Cloud is coming soon', wrap).className = 'coming-soon-title';
  el('p', 'Your chats, Library and settings on every device, and soon, sharing by link. Reach your computers from anywhere.', wrap).className = 'coming-soon-lede';
  el('p', 'Join the waitlist and get an early-access offer when we open.', wrap).className = 'coming-soon-sub';

  const form = el('form', null, wrap);
  form.className = 'coming-soon-form';

  const emailInp = el('input', null, form);
  emailInp.type = 'email';
  emailInp.name = 'email';
  emailInp.placeholder = 'you@example.com';
  emailInp.className = 'cs-email-input';
  emailInp.required = true;
  emailInp.autocomplete = 'email';
  if (prefillEmail) emailInp.value = prefillEmail;

  const mktLabel = el('label', null, form);
  mktLabel.className = 'cs-mkt-label';
  const mktCheck = el('input', null, mktLabel);
  mktCheck.type = 'checkbox';
  mktCheck.name = 'marketing';
  el('span', 'Also send me product news', mktLabel);

  const submitBtn = el('button', 'Join the waitlist', form);
  submitBtn.type = 'submit';
  submitBtn.className = 'btn btn-primary cs-submit';

  const legal = el('p', null, wrap);
  legal.className = 'coming-soon-legal';
  legal.innerHTML = 'By joining you agree to our <a href="/privacy">Privacy policy</a>.';

  const signinLink = el('p', null, wrap);
  signinLink.className = 'coming-soon-signin';
  signinLink.innerHTML = 'Beta tester? <a href="#" id="cs-signin-link">Sign in</a>';
  document.getElementById('cs-signin-link').onclick = function(e) { e.preventDefault(); login(true); };

  let done = false;
  form.onsubmit = async function(e) {
    e.preventDefault();
    if (done) return;
    const email = emailInp.value.trim();
    if (!email) return;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Joining...';
    try {
      const res = await fetch('https://nekko-agent-api.fly.dev/v1/signups', {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({email, list: 'cloud', source: 'account', marketing: mktCheck.checked, policyVersion: '2026-12-07'}),
      });
      if (!res.ok) throw new Error('Join failed');
      done = true;
      wrap.replaceChildren();
      el('h1', "You're on the list", wrap).className = 'coming-soon-title';
      el('p', "We'll email you when Nekko Cloud opens.", wrap).className = 'coming-soon-lede';
      const sl2 = el('p', null, wrap);
      sl2.className = 'coming-soon-signin';
      sl2.innerHTML = 'Beta tester? <a href="#" id="cs-signin-link2">Sign in</a>';
      document.getElementById('cs-signin-link2').onclick = function(e2) { e2.preventDefault(); login(true); };
    } catch (err) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Join the waitlist';
      const fb = el('p', 'Something went wrong. Please try again.', wrap);
      fb.className = 'coming-soon-error';
      setTimeout(() => fb.remove(), 4000);
    }
  };
}

function login(skipAvailabilityCheck) {
  nav.hidden = true;
  nav.replaceChildren();
  main.replaceChildren();
  account = null;

  const params2 = new URLSearchParams(location.search);
  const offerCode = params2.get('offer') || getSavedOfferCode();
  let callout = null;
  if (offerCode) {
    callout = document.createElement('div');
    callout.className = 'offer-callout';
    el('div', null, callout).style.fontSize = '20px';
    el('div', 'Offer applied: ' + offerCode, callout).className = 'offer-text';
  }

  if (!skipAvailabilityCheck) {
    // Check if sign-up is in waitlist mode; show Coming soon if so.
    fetch('https://nekko-agent-api.fly.dev/v1/cloud/availability', {cache: 'no-store'})
      .then(r => r.json())
      .then(data => {
        if (data && data.signups === 'waitlist') { showComingSoon(); return; }
        doSignIn();
      })
      .catch(() => doSignIn()); // On error, fall through to sign-in (safe for beta testers)
    return;
  }

  doSignIn();

  function doSignIn() {
    signIn(main, async a => {
      account = a;
      const to = params2.get('to');
      if (to === 'close') await show('close');
      else await show('overview');
    }, callout, function onError(err) {
      // 403 account-not-available: beta sign-up is closed for this email.
      if (err && err.code === 'account-not-available') {
        const emailInput = main.querySelector('input[type="email"]');
        const prefill = emailInput ? emailInput.value.trim() : '';
        showComingSoon(prefill);
      }
    });
  }
}

// -------------------------------------------------------------------------
// Bootstrap
// -------------------------------------------------------------------------
login(false);
