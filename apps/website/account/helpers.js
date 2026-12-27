/**
 * Pure helper functions for the account pages.
 * No DOM, no fetch -- fully testable in a Node environment.
 */

/**
 * Format minor currency units (cents) to a human-readable string.
 * e.g. formatMoney(2000, 'usd') => '$20.00'
 */
export function formatMoney(minorUnits, currency) {
  if (typeof minorUnits !== 'number' || !currency) return '';
  const amount = minorUnits / 100;
  try {
    return new Intl.NumberFormat('en', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    // Fallback for unknown currency codes
    return currency.toUpperCase() + ' ' + amount.toFixed(2);
  }
}

/**
 * Format an ISO date string to a readable date.
 * e.g. formatDate('2027-01-07T00:00:00Z') => 'Jan 7, 2027'
 */
export function formatDate(isoString) {
  if (!isoString) return '';
  try {
    return new Intl.DateTimeFormat('en', {year: 'numeric', month: 'short', day: 'numeric'})
      .format(new Date(isoString));
  } catch {
    return isoString;
  }
}

/**
 * Format a date as a relative "N days" label (used for trial countdowns).
 * Returns e.g. '7 days', '1 day', '0 days'.
 */
export function daysUntil(isoString) {
  if (!isoString) return '';
  const now = Date.now();
  const target = new Date(isoString).getTime();
  const days = Math.max(0, Math.ceil((target - now) / (1000 * 60 * 60 * 24)));
  return days === 1 ? '1 day' : days + ' days';
}

/**
 * Human-readable interval label.
 * e.g. intervalLabel('month') => 'Monthly', intervalLabel('year') => 'Yearly'
 */
export function intervalLabel(interval) {
  if (interval === 'month') return 'Monthly';
  if (interval === 'year') return 'Yearly';
  return '';
}

/**
 * Per-interval renewal label: 'per month' or 'per year'.
 */
export function intervalPer(interval) {
  if (interval === 'month') return 'per month';
  if (interval === 'year') return 'per year';
  return '';
}

/**
 * Derive a canonical plan display state from a BillingAccount object.
 *
 * Returns one of:
 *   'free'            - no subscription, on the free plan
 *   'trialing'        - in a trial, payment method on file
 *   'trialing-no-card'- in a trial, no payment method on file
 *   'active'          - paid and active subscription
 *   'active-cancels'  - active but set to cancel at period end
 *   'past-due'        - payment failed, subscription past due
 *   'billing-off'     - billing routes returned 404 (feature not enabled)
 *   'none'            - unknown / no billing data
 */
export function derivePlanState(billing) {
  if (!billing) return 'none';
  const {status, plan, paymentMethod, cancelAtPeriodEnd} = billing;
  if (status === 'none' || (!status && plan === 'free')) return 'free';
  if (status === 'trialing') return paymentMethod ? 'trialing' : 'trialing-no-card';
  if (status === 'active') return cancelAtPeriodEnd ? 'active-cancels' : 'active';
  if (status === 'past_due') return 'past-due';
  if (status === 'canceled') return 'free';
  return 'none';
}

/**
 * Build the plan detail string shown below the plan name.
 * e.g. 'Monthly · renews Jan 7, 2027 · Visa ending 4242'
 */
export function planDetailLine(billing) {
  if (!billing) return '';
  const {interval, currentPeriodEnd, cancelAtPeriodEnd, trialEndsAt, paymentMethod, status} = billing;
  const parts = [];
  if (status === 'trialing') {
    parts.push('Trial ends ' + formatDate(trialEndsAt));
  } else if (interval) {
    parts.push(intervalLabel(interval));
    if (cancelAtPeriodEnd && currentPeriodEnd) {
      parts.push('cancels ' + formatDate(currentPeriodEnd));
    } else if (currentPeriodEnd) {
      parts.push('renews ' + formatDate(currentPeriodEnd));
    }
  }
  if (paymentMethod) {
    const wallet = {apple_pay: 'Apple Pay', google_pay: 'Google Pay'}[paymentMethod.wallet];
    const card = paymentMethod.brand + ' ending ' + paymentMethod.last4;
    parts.push(wallet ? wallet + ' (' + card + ')' : card);
  }
  return parts.join(' · ');
}

/**
 * Friendly label for a test payment method ID.
 */
export function testMethodLabel(id) {
  const labels = {
    'visa-success': 'Visa ending 4242 (succeeds)',
    'visa-declines': 'Visa ending 0002 (declines)',
    'mastercard-success': 'Mastercard ending 4444 (succeeds)',
    'amex-success': 'Amex ending 8431 (succeeds)',
    'apple-pay-success': 'Apple Pay (succeeds)',
    'apple-pay-declines': 'Apple Pay (declines)',
    'google-pay-success': 'Google Pay (succeeds)',
    'google-pay-declines': 'Google Pay (declines)',
  };
  return labels[id] || id;
}

/** Format a tax rate as a percentage string. e.g. 0.21 => '21%' */
export function formatTaxRate(rate) {
  if (rate == null) return '';
  return (rate * 100).toFixed(0) + '%';
}

/**
 * An invoice's address if it is one we open: on Nekko Cloud itself (`base`),
 * our own domain or the payment provider's. Null for anything else.
 */
export function invoiceUrl(url, base) {
  try {
    const u = new URL(url);
    if (u.origin === new URL(base).origin) return u.href;
    const ours = u.hostname === 'nekko-agent-api.fly.dev' || u.hostname.endsWith('.nekkoagent.com');
    return u.protocol === 'https:' && (ours || ['invoice.stripe.com', 'pay.stripe.com'].includes(u.hostname)) ? u.href : null;
  } catch {
    return null;
  }
}
