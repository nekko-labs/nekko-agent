#!/usr/bin/env node
// Creates Nekko Cloud Pro's Stripe objects from a private offers file: the
// product, the monthly and yearly prices, and a coupon plus a promotion code
// per offer. The values (prices, offers, trial and referral terms) are never
// kept in this repo: pass them at run time with --offers <path>.
//
//   node scripts/stripe-setup.mjs --offers <path>           dry run: prints what it would do
//   node scripts/stripe-setup.mjs --offers <path> --apply   creates what is missing
//   node scripts/stripe-setup.mjs --help                    this text and the file's schema
//
// Reads the key from STRIPE_SECRET_KEY in the environment only. Run it with a
// test-mode key first. To keep the key out of the shell, inject it:
//   hypergate run --agent claude-code --with <stripe-credential-id> -- node scripts/stripe-setup.mjs --offers <path> --apply
//
// Idempotent: every object has a fixed id or lookup key, so a second run finds
// them and creates nothing. Stripe prices and coupons cannot be edited, so if
// the file now disagrees with what exists the script says so and exits 2
// instead of changing anything; make a new price (or a new offer code) then.
// A promotion code's active flag and metadata are updated in place.
// A dry run without a key only prints the plan; with a key it also reads
// Stripe (GET only) to show what already exists.
//
// How offers become Stripe objects (Stripe is the source of truth; the Cloud
// API reads promotion codes at checkout and keeps no list of codes):
//   kind "percent": coupon nekko-<code> (percent off, repeating for `months`)
//                   and a promotion code <CODE>.
//   kind "trial":   a marker coupon (100% off once, which a $0 trial invoice
//                   absorbs) and a promotion code <CODE> whose metadata
//                   trial_days is the trial length that replaces the standard one.
//
// Offers file schema (JSON; every field is required unless marked optional):
//   {
//     "note": "<optional free text, ignored>",
//     "seller": "<optional legal name, stored as product metadata>",
//     "currency": "<three-letter ISO code, lowercase>",
//     "pro": { "monthlyCents": <positive integer>, "yearlyCents": <positive integer>, "trialDays": <integer, 0 for none> },
//     "referral": { "referredTrialDays": <integer>, "referrerCreditMonths": <integer, at least 1>, "capPerYear": <integer, at least 1> },
//     "offers": [
//       { "code": "<lowercase letters, digits, hyphens>", "active": <true|false>, "title": "<text>", "expires": "<ISO date or null>",
//         "kind": "percent", "percentOff": <1 to 100>, "months": <integer, at least 1> },
//       { "code": "<...>", "active": <true|false>, "title": "<text>", "expires": null,
//         "kind": "trial", "trialDays": <integer, at least 1> }
//     ]
//   }
// Offers may carry any extra fields (an "audience" note, say); they are ignored.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PRODUCT_ID = 'nekko-cloud-pro';
export const PRICE_KEYS = { month: 'nekko_pro_monthly', year: 'nekko_pro_yearly' };
export const couponId = (code) => `nekko-${code}`;

/** Throws a message naming the first thing wrong with an offers file. */
export function validate(f) {
  const bad = (m) => { throw new Error(`offers file: ${m}`); };
  const int = (v, min) => Number.isInteger(v) && v >= min;
  if (!f || typeof f !== 'object') bad('must be a JSON object');
  if (!/^[a-z]{3}$/.test(f.currency ?? '')) bad('"currency" must be a lowercase three-letter code');
  if (!int(f.pro?.monthlyCents, 1) || !int(f.pro?.yearlyCents, 1)) bad('"pro.monthlyCents" and "pro.yearlyCents" must be positive integers');
  if (!int(f.pro?.trialDays, 0)) bad('"pro.trialDays" must be an integer, 0 or more');
  const r = f.referral;
  if (!int(r?.referredTrialDays, 0) || !int(r?.referrerCreditMonths, 1) || !int(r?.capPerYear, 1)) bad('"referral" needs referredTrialDays (0 or more), referrerCreditMonths (1 or more) and capPerYear (1 or more)');
  if (!Array.isArray(f.offers)) bad('"offers" must be a list');
  const seen = new Set();
  for (const o of f.offers) {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(o?.code ?? '')) bad(`offer code ${JSON.stringify(o?.code)} must be 2 to 40 lowercase letters, digits or hyphens`);
    if (o.code.startsWith('r-')) bad(`offer code "${o.code}" must not start with "r-" (referral codes)`);
    if (seen.has(o.code)) bad(`offer code "${o.code}" is listed twice`);
    seen.add(o.code);
    if (typeof o.active !== 'boolean') bad(`offer "${o.code}" needs "active": true or false`);
    if (typeof o.title !== 'string' || !o.title.trim()) bad(`offer "${o.code}" needs a "title"`);
    if (o.expires != null && Number.isNaN(Date.parse(o.expires))) bad(`offer "${o.code}" has an unreadable "expires"`);
    if (o.kind === 'percent') {
      if (!(Number.isInteger(o.percentOff) && o.percentOff >= 1 && o.percentOff <= 100) || !int(o.months, 1)) bad(`percent offer "${o.code}" needs percentOff (1 to 100) and months (1 or more)`);
    } else if (o.kind === 'trial') {
      if (!int(o.trialDays, 1)) bad(`trial offer "${o.code}" needs trialDays (1 or more)`);
    } else bad(`offer "${o.code}" has kind ${JSON.stringify(o.kind)}; use "percent" or "trial"`);
  }
  return f;
}

/** The objects the offers file calls for, as plain data. */
export function plan(f) {
  return {
    product: { id: PRODUCT_ID, name: 'Nekko Cloud Pro', seller: f.seller ?? '' },
    prices: [
      { key: PRICE_KEYS.month, interval: 'month', cents: f.pro.monthlyCents, currency: f.currency, envName: 'STRIPE_PRICE_PRO' },
      { key: PRICE_KEYS.year, interval: 'year', cents: f.pro.yearlyCents, currency: f.currency, envName: 'STRIPE_PRICE_PRO_YEARLY' },
    ],
    offers: f.offers.map((o) => ({
      couponId: couponId(o.code), name: o.title, code: o.code.toUpperCase(), active: o.active, expires: o.expires ?? null,
      kind: o.kind,
      percentOff: o.kind === 'percent' ? o.percentOff : 100,
      months: o.kind === 'percent' ? o.months : 0,
      trialDays: o.kind === 'trial' ? o.trialDays : 0,
    })),
    settings: {
      NEKKO_BILLING_TRIAL_DAYS: String(f.pro.trialDays),
      NEKKO_REFERRALS_ENABLED: 'true',
      NEKKO_REFERRAL_TRIAL_DAYS: String(f.referral.referredTrialDays),
      NEKKO_REFERRAL_CREDIT_MONTHS: String(f.referral.referrerCreditMonths),
      NEKKO_REFERRAL_CAP_PER_YEAR: String(f.referral.capPerYear),
    },
  };
}

class StripeApi {
  constructor(key, fetchImpl) { this.key = key; this.fetch = fetchImpl; }
  async call(method, path, form, idem) {
    const body = form ? new URLSearchParams(form).toString() : undefined;
    const url = `https://api.stripe.com${path}${method === 'GET' && body ? `?${body}` : ''}`;
    const res = await this.fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${this.key}`,
        ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...(idem ? { 'idempotency-key': idem } : {}),
      },
      body: method === 'POST' ? body : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(String(json.error?.message ?? `Stripe answered ${res.status}`).slice(0, 200));
      err.status = res.status;
      throw err;
    }
    return json;
  }
  async maybe(path, form) {
    try { return await this.call('GET', path, form); } catch (e) { if (e.status === 404) return null; throw e; }
  }
}

/**
 * Runs the plan. `apply` false only reads (and only with a key). Returns
 * `{ lines, secrets, drift }`: what to print, the Fly secrets to set, and
 * whether something Stripe holds disagrees with the file.
 */
export async function run({ offers: file, key, apply = false, fetchImpl = fetch }) {
  const p = plan(validate(file));
  const lines = [];
  const secrets = {};
  let drift = false;
  const say = (s) => lines.push(s);
  if (apply && !key) throw new Error('--apply needs a Stripe key.');
  const api = key ? new StripeApi(key, fetchImpl) : null;
  const verb = apply ? 'create' : 'would create';
  const money = (cents, cur) => `${(cents / 100).toFixed(2)} ${cur.toUpperCase()}`;

  if (!api) say('No STRIPE_SECRET_KEY: printing the plan only, nothing is read from Stripe.');

  // Product
  const product = api ? await api.maybe(`/v1/products/${PRODUCT_ID}`) : null;
  if (product) say(`product ${PRODUCT_ID}: exists`);
  else {
    say(`product ${PRODUCT_ID}: ${verb} "${p.product.name}"`);
    if (apply) await api.call('POST', '/v1/products', { id: PRODUCT_ID, name: p.product.name, ...(p.product.seller ? { 'metadata[seller]': p.product.seller } : {}) }, 'nekko-setup:product');
  }

  // Prices
  for (const price of p.prices) {
    const found = api ? (await api.call('GET', '/v1/prices', { 'lookup_keys[0]': price.key, active: 'true' })).data?.[0] : null;
    if (found) {
      const same = found.unit_amount === price.cents && found.currency === price.currency && found.recurring?.interval === price.interval;
      if (!same) {
        drift = true;
        say(`price ${price.key}: DIFFERS from the file (Stripe ${found.unit_amount} ${found.currency} per ${found.recurring?.interval}, file ${price.cents} ${price.currency} per ${price.interval}). Prices cannot be edited: create a new one with transfer_lookup_key, then set ${price.envName}.`);
      } else say(`price ${price.key}: exists (${found.id}) ${money(price.cents, price.currency)} per ${price.interval}`);
      secrets[price.envName] = found.id;
      continue;
    }
    say(`price ${price.key}: ${verb} ${money(price.cents, price.currency)} per ${price.interval}`);
    if (apply) {
      const made = await api.call('POST', '/v1/prices', {
        product: PRODUCT_ID, currency: price.currency, unit_amount: String(price.cents),
        'recurring[interval]': price.interval, lookup_key: price.key, nickname: `Nekko Cloud Pro, ${price.interval}ly`,
      }, `nekko-setup:price:${price.key}:${price.cents}:${price.currency}`);
      secrets[price.envName] = made.id;
    } else secrets[price.envName] = '(created on --apply)';
  }

  // A coupon and a promotion code per offer
  for (const o of p.offers) {
    const label = o.kind === 'percent' ? `${o.percentOff}% off for ${o.months} months` : `${o.trialDays}-day trial (marker coupon)`;
    const coupon = api ? await api.maybe(`/v1/coupons/${o.couponId}`) : null;
    if (coupon) {
      const same = coupon.percent_off === o.percentOff
        && (o.kind === 'percent' ? coupon.duration === 'repeating' && coupon.duration_in_months === o.months : coupon.duration === 'once');
      if (!same) { drift = true; say(`coupon ${o.couponId}: DIFFERS from the file (${label}). Coupons cannot be edited: use a new offer code.`); }
      else say(`coupon ${o.couponId}: exists (${label})`);
    } else {
      say(`coupon ${o.couponId}: ${verb} ${label}`);
      if (apply) {
        await api.call('POST', '/v1/coupons', {
          id: o.couponId, name: o.name, percent_off: String(o.percentOff),
          ...(o.kind === 'percent' ? { duration: 'repeating', duration_in_months: String(o.months) } : { duration: 'once' }),
        }, `nekko-setup:coupon:${o.couponId}`);
      }
    }
    const promo = api ? (await api.call('GET', '/v1/promotion_codes', { code: o.code })).data?.[0] : null;
    if (promo) {
      const wantTrial = o.kind === 'trial' ? String(o.trialDays) : undefined;
      const haveTrial = promo.metadata?.trial_days;
      const changes = {};
      if (promo.active !== o.active) changes.active = String(o.active);
      if ((wantTrial ?? '') !== (haveTrial ?? '')) changes['metadata[trial_days]'] = wantTrial ?? '';
      if (Object.keys(changes).length) {
        say(`promotion code ${o.code}: ${apply ? 'update' : 'would update'} ${Object.keys(changes).join(', ')}`);
        if (apply) await api.call('POST', `/v1/promotion_codes/${promo.id}`, changes);
      } else say(`promotion code ${o.code}: exists (${o.active ? 'active' : 'inactive'})`);
    } else {
      say(`promotion code ${o.code}: ${verb} (${o.active ? 'active' : 'inactive'}${o.expires ? `, expires ${o.expires}` : ''})`);
      if (apply) {
        const form = { coupon: o.couponId, code: o.code, active: String(o.active) };
        if (o.kind === 'trial') form['metadata[trial_days]'] = String(o.trialDays);
        if (o.expires) form.expires_at = String(Math.floor(Date.parse(o.expires) / 1000));
        await api.call('POST', '/v1/promotion_codes', form, `nekko-setup:promo:${o.code}`);
      }
    }
  }

  for (const [k, v] of Object.entries(p.settings)) secrets[k] = v;
  return { lines, secrets, drift };
}

const HELP = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) { console.log(HELP); return; }
  const apply = args.includes('--apply') && !args.includes('--dry-run');
  const at = args.indexOf('--offers');
  const file = at >= 0 ? args[at + 1] : '';
  if (!file) { console.error('Pass the private offers file: --offers <path> (see --help for its schema).'); process.exit(1); }
  const key = process.env.STRIPE_SECRET_KEY || '';
  if (apply && !key) { console.error('--apply needs STRIPE_SECRET_KEY in the environment (try: hypergate run --agent claude-code --with <stripe-credential-id> -- node scripts/stripe-setup.mjs --offers <path> --apply).'); process.exit(1); }
  if (key && !/^(sk|rk)_(test|live)_/.test(key)) { console.error('STRIPE_SECRET_KEY does not look like a Stripe secret key.'); process.exit(1); }
  const offers = JSON.parse(readFileSync(file, 'utf8'));
  console.log(apply ? `Applying to Stripe (${/_live_/.test(key) ? 'LIVE' : 'test'} mode).` : 'Dry run (add --apply to create anything).');
  const { lines, secrets, drift } = await run({ offers, key, apply });
  for (const l of lines) console.log(l);
  console.log('\nSet these on Fly (the app also needs STRIPE_SECRET_KEY and the webhook signing secret STRIPE_WEBHOOK_SECRET):');
  console.log(`fly secrets set -a nekko-agent-api ${Object.entries(secrets).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  console.log('\nStill by hand in the Stripe dashboard: a webhook endpoint for https://nekko-agent-api.fly.dev/v1/billing/webhook with the events checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted and invoice.paid; the Customer Portal; tax and the business details.');
  if (drift) process.exit(2);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`Stripe setup failed: ${e.message}`); process.exit(1); });
}
