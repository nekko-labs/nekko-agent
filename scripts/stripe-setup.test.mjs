// The Stripe setup script (#3935) against a stand-in Stripe: a dry run changes
// nothing, --apply creates the catalog's objects, a second run creates nothing,
// and a price that disagrees with the catalog is reported, never changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PRODUCT_ID, plan, run } from './stripe-setup.mjs';

const catalog = JSON.parse(readFileSync(new URL('../packages/shared/src/plan-catalog.json', import.meta.url), 'utf8'));
const KEY = 'sk_test_supersecretvalue';

function fakeStripe() {
  const db = { products: new Map(), prices: [], coupons: new Map(), promos: [] };
  const log = [];
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const form = method === 'POST' ? Object.fromEntries(new URLSearchParams(String(init.body))) : Object.fromEntries(url.searchParams);
    log.push({ method, path: url.pathname, form, auth: init.headers.authorization });
    const p = url.pathname;
    if (method === 'GET' && p.startsWith('/v1/products/')) return db.products.get(p.split('/').pop()) ? json(200, db.products.get(p.split('/').pop())) : json(404, { error: { message: 'No such product' } });
    if (method === 'POST' && p === '/v1/products') { db.products.set(form.id, { id: form.id }); return json(200, { id: form.id }); }
    if (method === 'GET' && p === '/v1/prices') return json(200, { data: db.prices.filter((x) => x.lookup_key === form['lookup_keys[0]']) });
    if (method === 'POST' && p === '/v1/prices') {
      const price = { id: `price_${db.prices.length + 1}`, unit_amount: Number(form.unit_amount), currency: form.currency, recurring: { interval: form['recurring[interval]'] }, lookup_key: form.lookup_key };
      db.prices.push(price);
      return json(200, price);
    }
    if (method === 'GET' && p.startsWith('/v1/coupons/')) return db.coupons.get(p.split('/').pop()) ? json(200, db.coupons.get(p.split('/').pop())) : json(404, { error: { message: 'No such coupon' } });
    if (method === 'POST' && p === '/v1/coupons') { db.coupons.set(form.id, { id: form.id, percent_off: Number(form.percent_off), duration: form.duration, duration_in_months: Number(form.duration_in_months) }); return json(200, { id: form.id }); }
    if (method === 'GET' && p === '/v1/promotion_codes') return json(200, { data: db.promos.filter((x) => x.code === form.code) });
    if (method === 'POST' && p === '/v1/promotion_codes') { db.promos.push({ id: `promo_${db.promos.length + 1}`, code: form.code, coupon: form.coupon, active: form.active === 'true' }); return json(200, {}); }
    if (method === 'POST' && p.startsWith('/v1/promotion_codes/')) { db.promos.find((x) => x.id === p.split('/').pop()).active = form.active === 'true'; return json(200, {}); }
    return json(404, { error: { message: `no route ${method} ${p}` } });
  };
  return { db, log, fetchImpl };
}
const writes = (log) => log.filter((c) => c.method === 'POST');

test('the plan follows the catalog: $20 and $180, a coupon per percent offer, none for trials', () => {
  const p = plan(catalog);
  assert.deepEqual(p.prices.map((x) => [x.interval, x.cents, x.currency]), [['month', 2000, 'usd'], ['year', 18000, 'usd']]);
  assert.deepEqual(p.coupons.map((c) => c.id), catalog.billing.offers.filter((o) => o.kind === 'percent').map((o) => `nekko-${o.code}`));
  assert.equal(p.coupons.find((c) => c.id === 'nekko-founder').percentOff, 40);
  assert.ok(p.trialOffers.some((t) => t.code === 'card' && t.days === 30));
  assert.equal(p.product.metadata.seller, 'Nekko Labs LLC');
});

test('a dry run without a key prints the plan and touches nothing', async () => {
  const s = fakeStripe();
  const out = await run({ catalog, key: '', fetchImpl: s.fetchImpl });
  assert.equal(s.log.length, 0);
  assert.match(out.lines.join('\n'), /would create 20\.00 USD per month/);
  assert.match(out.lines.join('\n'), /would create 180\.00 USD per year/);
  assert.equal(out.drift, false);
});

test('a dry run with a key only reads', async () => {
  const s = fakeStripe();
  await run({ catalog, key: KEY, fetchImpl: s.fetchImpl });
  assert.ok(s.log.length > 0);
  assert.equal(writes(s.log).length, 0);
  assert.ok(s.log.every((c) => c.method === 'GET'));
});

test('--apply creates the product, both prices, the coupons and promotion codes, with inactive offers inactive', async () => {
  const s = fakeStripe();
  const out = await run({ catalog, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.ok(s.db.products.has(PRODUCT_ID));
  assert.deepEqual(s.db.prices.map((x) => [x.lookup_key, x.unit_amount]), [['nekko_pro_monthly', 2000], ['nekko_pro_yearly', 18000]]);
  assert.equal(s.db.coupons.get('nekko-founder').duration, 'repeating');
  assert.equal(s.db.coupons.get('nekko-founder').duration_in_months, 12);
  const founder = s.db.promos.find((x) => x.code === 'FOUNDER');
  assert.equal(founder.active, true);
  assert.equal(s.db.promos.find((x) => x.code === 'SHOW-HN').active, false);
  assert.deepEqual(out.secrets, { STRIPE_PRICE_PRO: 'price_1', STRIPE_PRICE_PRO_YEARLY: 'price_2' });
  assert.ok(s.log.every((c) => c.auth === `Bearer ${KEY}`));
  assert.ok(!out.lines.join('\n').includes(KEY), 'the key is never printed');
});

test('a second --apply creates nothing and reports the same ids', async () => {
  const s = fakeStripe();
  await run({ catalog, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  const before = s.log.length;
  const again = await run({ catalog, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.equal(writes(s.log.slice(before)).length, 0);
  assert.deepEqual(again.secrets, { STRIPE_PRICE_PRO: 'price_1', STRIPE_PRICE_PRO_YEARLY: 'price_2' });
  assert.equal(again.drift, false);
});

test('a catalog change to an offer on an existing code is reported and an inactive flip is applied', async () => {
  const s = fakeStripe();
  await run({ catalog, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  const flipped = structuredClone(catalog);
  flipped.billing.offers.find((o) => o.code === 'show-hn').active = true;
  await run({ catalog: flipped, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.equal(s.db.promos.find((x) => x.code === 'SHOW-HN').active, true);

  const changed = structuredClone(catalog);
  changed.billing.offers.find((o) => o.code === 'founder').percentOff = 50;
  const out = await run({ catalog: changed, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.equal(out.drift, true);
  assert.equal(s.db.coupons.get('nekko-founder').percent_off, 40, 'nothing already in Stripe is changed');
});

test('a price that disagrees with the catalog is reported, not replaced', async () => {
  const s = fakeStripe();
  await run({ catalog, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  const pricier = structuredClone(catalog);
  pricier.billing.pro.monthlyCents = 2500;
  const before = s.log.length;
  const out = await run({ catalog: pricier, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.equal(out.drift, true);
  assert.match(out.lines.join('\n'), /price nekko_pro_monthly: DIFFERS/);
  assert.equal(writes(s.log.slice(before)).filter((c) => c.path === '/v1/prices').length, 0);
  assert.equal(s.db.prices.length, 2);
});

test('a Stripe error stops the run with its message and never the key', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'Invalid API Key provided' } }) });
  await assert.rejects(() => run({ catalog, key: KEY, apply: true, fetchImpl }), (e) => /Invalid API Key/.test(e.message) && !e.message.includes(KEY));
});
