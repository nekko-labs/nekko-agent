#!/usr/bin/env node
// Creates Nekko Cloud Pro's Stripe objects from the plan catalog (#3935): the
// product, the monthly and yearly prices, a coupon and a promotion code per
// percent offer. Trial offers (first month free) need no Stripe object; the
// Cloud API turns them into a longer trial at checkout.
//
//   node scripts/stripe-setup.mjs                 dry run: prints what it would do
//   node scripts/stripe-setup.mjs --apply         creates what is missing
//
// Reads the key from STRIPE_SECRET_KEY in the environment only. Run it with a
// test-mode key first. To keep the key out of the shell, inject it:
//   hypergate run --agent claude-code --with <stripe-credential-id> -- node scripts/stripe-setup.mjs --apply
//
// Idempotent: every object has a fixed id or lookup key, so a second run finds
// them and creates nothing. Stripe prices and coupons cannot be edited, so if
// the catalog now disagrees with what exists the script says so and exits 2
// instead of changing anything; make a new price (or a new offer code) then.
// A dry run without a key only prints the plan; with a key it also reads
// Stripe (GET only) to show what already exists.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PRODUCT_ID = 'nekko-cloud-pro';
export const PRICE_KEYS = { month: 'nekko_pro_monthly', year: 'nekko_pro_yearly' };
export const couponId = (code) => `nekko-${code}`;

/** The objects the catalog calls for, as plain data. */
export function plan(catalog) {
  const b = catalog.billing;
  const percent = b.offers.filter((o) => o.kind === 'percent');
  return {
    product: { id: PRODUCT_ID, name: 'Nekko Cloud Pro', metadata: { seller: b.entity } },
    prices: [
      { key: PRICE_KEYS.month, interval: 'month', cents: b.pro.monthlyCents, currency: b.currency, envName: 'STRIPE_PRICE_PRO' },
      { key: PRICE_KEYS.year, interval: 'year', cents: b.pro.yearlyCents, currency: b.currency, envName: 'STRIPE_PRICE_PRO_YEARLY' },
    ],
    coupons: percent.map((o) => ({ id: couponId(o.code), name: o.title, percentOff: o.percentOff, months: o.months, code: o.code.toUpperCase(), active: o.active, expires: o.expires })),
    trialOffers: b.offers.filter((o) => o.kind === 'trial').map((o) => ({ code: o.code, days: o.trialDays, active: o.active })),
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
 * whether something Stripe holds disagrees with the catalog.
 */
export async function run({ catalog, key, apply = false, fetchImpl = fetch }) {
  const p = plan(catalog);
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
    if (apply) await api.call('POST', '/v1/products', { id: PRODUCT_ID, name: p.product.name, 'metadata[seller]': p.product.metadata.seller }, `nekko-setup:product`);
  }

  // Prices
  for (const price of p.prices) {
    const found = api ? (await api.call('GET', '/v1/prices', { 'lookup_keys[0]': price.key, active: 'true' })).data?.[0] : null;
    if (found) {
      const same = found.unit_amount === price.cents && found.currency === price.currency && found.recurring?.interval === price.interval;
      if (!same) {
        drift = true;
        say(`price ${price.key}: DIFFERS from the catalog (Stripe ${found.unit_amount} ${found.currency} per ${found.recurring?.interval}, catalog ${price.cents} ${price.currency} per ${price.interval}). Prices cannot be edited: create a new one with transfer_lookup_key, then set ${price.envName}.`);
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

  // Coupons and promotion codes for percent offers
  for (const c of p.coupons) {
    const coupon = api ? await api.maybe(`/v1/coupons/${c.id}`) : null;
    if (coupon) {
      const same = coupon.percent_off === c.percentOff && coupon.duration === 'repeating' && coupon.duration_in_months === c.months;
      if (!same) { drift = true; say(`coupon ${c.id}: DIFFERS from the catalog (Stripe ${coupon.percent_off}% for ${coupon.duration_in_months} months, catalog ${c.percentOff}% for ${c.months}). Coupons cannot be edited: use a new offer code.`); }
      else say(`coupon ${c.id}: exists (${c.percentOff}% off for ${c.months} months)`);
    } else {
      say(`coupon ${c.id}: ${verb} ${c.percentOff}% off for ${c.months} months`);
      if (apply) await api.call('POST', '/v1/coupons', { id: c.id, name: c.name, percent_off: String(c.percentOff), duration: 'repeating', duration_in_months: String(c.months), 'metadata[offer_code]': c.id.slice('nekko-'.length) }, `nekko-setup:coupon:${c.id}`);
    }
    const promo = api ? (await api.call('GET', '/v1/promotion_codes', { code: c.code })).data?.[0] : null;
    if (promo) {
      if (promo.active !== c.active) {
        say(`promotion code ${c.code}: ${apply ? 'set' : 'would set'} active=${c.active}`);
        if (apply) await api.call('POST', `/v1/promotion_codes/${promo.id}`, { active: String(c.active) });
      } else say(`promotion code ${c.code}: exists (${c.active ? 'active' : 'inactive'})`);
    } else {
      say(`promotion code ${c.code}: ${verb} (${c.active ? 'active' : 'inactive'}${c.expires ? `, expires ${c.expires}` : ''})`);
      if (apply) {
        const form = { coupon: c.id, code: c.code, active: String(c.active) };
        if (c.expires) form.expires_at = String(Math.floor(Date.parse(c.expires) / 1000));
        await api.call('POST', '/v1/promotion_codes', form, `nekko-setup:promo:${c.code}`);
      }
    }
  }

  for (const t of p.trialOffers) say(`offer ${t.code}: ${t.days}-day trial, nothing to create in Stripe (${t.active ? 'active' : 'inactive'} in the catalog)`);
  return { lines, secrets, drift };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply') && !args.includes('--dry-run');
  const key = process.env.STRIPE_SECRET_KEY || '';
  if (apply && !key) { console.error('--apply needs STRIPE_SECRET_KEY in the environment (try: hypergate run --agent claude-code --with <stripe-credential-id> -- node scripts/stripe-setup.mjs --apply).'); process.exit(1); }
  if (key && !/^(sk|rk)_(test|live)_/.test(key)) { console.error('STRIPE_SECRET_KEY does not look like a Stripe secret key.'); process.exit(1); }
  const catalog = JSON.parse(readFileSync(new URL('../packages/shared/src/plan-catalog.json', import.meta.url), 'utf8'));
  console.log(apply ? `Applying to Stripe (${key.startsWith('sk_live') || key.startsWith('rk_live') ? 'LIVE' : 'test'} mode).` : 'Dry run (add --apply to create anything).');
  const { lines, secrets, drift } = await run({ catalog, key, apply });
  for (const l of lines) console.log(l);
  console.log('\nSet these on Fly (the app also needs STRIPE_SECRET_KEY and the webhook signing secret STRIPE_WEBHOOK_SECRET):');
  console.log(`fly secrets set -a nekko-agent-api ${Object.entries(secrets).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  console.log('\nStill by hand in the Stripe dashboard: a webhook endpoint for https://nekko-agent-api.fly.dev/v1/billing/webhook with the events checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted and invoice.paid; the Customer Portal; tax and the business details for Nekko Labs LLC.');
  if (drift) process.exit(2);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`Stripe setup failed: ${e.message}`); process.exit(1); });
}
