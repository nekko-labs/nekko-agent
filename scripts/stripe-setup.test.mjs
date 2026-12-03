// The Stripe setup script against a stand-in Stripe: a dry run changes
// nothing, --apply creates what the offers file calls for, a second run
// creates nothing, and a price that disagrees with the file is reported, never
// changed. The values here are made up; the real ones live in a private file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_ID, plan, run, validate } from './stripe-setup.mjs';

const KEY = 'sk_test_supersecretvalue';
const offers = () => structuredClone({
  note: 'test values',
  seller: 'Test Seller',
  currency: 'usd',
  pro: { monthlyCents: 999, yearlyCents: 9990, trialDays: 3 },
  referral: { referredTrialDays: 5, referrerCreditMonths: 1, capPerYear: 4 },
  offers: [
    { code: 'test-code', active: true, kind: 'percent', percentOff: 7, months: 2, title: 'Test offer', expires: null },
    { code: 'test-off', active: false, kind: 'percent', percentOff: 8, months: 1, title: 'Off offer', expires: null, audience: 'ignored' },
    { code: 'test-trial', active: true, kind: 'trial', trialDays: 9, title: 'Trial offer', expires: '2099-01-01' },
  ],
});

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
    const last = p.split('/').pop();
    if (method === 'GET' && p.startsWith('/v1/products/')) return db.products.get(last) ? json(200, db.products.get(last)) : json(404, { error: { message: 'No such product' } });
    if (method === 'POST' && p === '/v1/products') { db.products.set(form.id, { id: form.id }); return json(200, { id: form.id }); }
    if (method === 'GET' && p === '/v1/prices') return json(200, { data: db.prices.filter((x) => x.lookup_key === form['lookup_keys[0]']) });
    if (method === 'POST' && p === '/v1/prices') {
      const price = { id: `price_${db.prices.length + 1}`, unit_amount: Number(form.unit_amount), currency: form.currency, recurring: { interval: form['recurring[interval]'] }, lookup_key: form.lookup_key };
      db.prices.push(price);
      return json(200, price);
    }
    if (method === 'GET' && p.startsWith('/v1/coupons/')) return db.coupons.get(last) ? json(200, db.coupons.get(last)) : json(404, { error: { message: 'No such coupon' } });
    if (method === 'POST' && p === '/v1/coupons') { db.coupons.set(form.id, { id: form.id, percent_off: Number(form.percent_off), duration: form.duration, duration_in_months: form.duration_in_months ? Number(form.duration_in_months) : null }); return json(200, { id: form.id }); }
    if (method === 'GET' && p === '/v1/promotion_codes') return json(200, { data: db.promos.filter((x) => x.code === form.code) });
    if (method === 'POST' && p === '/v1/promotion_codes') {
      db.promos.push({ id: `promo_${db.promos.length + 1}`, code: form.code, coupon: form.coupon, active: form.active === 'true', metadata: form['metadata[trial_days]'] ? { trial_days: form['metadata[trial_days]'] } : {}, expires_at: form.expires_at });
      return json(200, {});
    }
    if (method === 'POST' && p.startsWith('/v1/promotion_codes/')) {
      const promo = db.promos.find((x) => x.id === last);
      if ('active' in form) promo.active = form.active === 'true';
      if ('metadata[trial_days]' in form) promo.metadata = form['metadata[trial_days]'] ? { trial_days: form['metadata[trial_days]'] } : {};
      return json(200, {});
    }
    return json(404, { error: { message: `no route ${method} ${p}` } });
  };
  return { db, log, fetchImpl };
}
const writes = (log) => log.filter((c) => c.method === 'POST');

test('the plan follows the file: its prices, a coupon and promotion code per offer, settings for Fly', () => {
  const p = plan(validate(offers()));
  assert.deepEqual(p.prices.map((x) => [x.interval, x.cents, x.currency]), [['month', 999, 'usd'], ['year', 9990, 'usd']]);
  assert.deepEqual(p.offers.map((o) => o.code), ['TEST-CODE', 'TEST-OFF', 'TEST-TRIAL']);
  assert.deepEqual(p.settings, { NEKKO_BILLING_TRIAL_DAYS: '3', NEKKO_REFERRALS_ENABLED: 'true', NEKKO_REFERRAL_TRIAL_DAYS: '5', NEKKO_REFERRAL_CREDIT_MONTHS: '1', NEKKO_REFERRAL_CAP_PER_YEAR: '4' });
});

test('a bad file is refused with a message naming the problem', () => {
  const bad = (fn) => { const o = offers(); fn(o); return () => validate(o); };
  assert.throws(bad((o) => { o.currency = 'USD'; }), /currency/);
  assert.throws(bad((o) => { o.pro.monthlyCents = 9.5; }), /monthlyCents/);
  assert.throws(bad((o) => { o.offers[0].kind = 'free'; }), /kind/);
  assert.throws(bad((o) => { o.offers[1].code = 'test-code'; }), /twice/);
  assert.throws(bad((o) => { o.offers[0].code = 'r-abc'; }), /referral/);
  assert.throws(bad((o) => { o.offers[0].percentOff = 0; }), /percentOff/);
  assert.throws(bad((o) => { o.referral.capPerYear = 0; }), /referral/);
  assert.doesNotThrow(() => validate(offers()));
});

test('a dry run without a key prints the plan and touches nothing', async () => {
  const s = fakeStripe();
  const out = await run({ offers: offers(), key: '', fetchImpl: s.fetchImpl });
  assert.equal(s.log.length, 0);
  assert.match(out.lines.join('\n'), /would create 9\.99 USD per month/);
  assert.equal(out.drift, false);
});

test('a dry run with a key only reads', async () => {
  const s = fakeStripe();
  await run({ offers: offers(), key: KEY, fetchImpl: s.fetchImpl });
  assert.ok(s.log.length > 0);
  assert.ok(s.log.every((c) => c.method === 'GET'));
});

test('--apply creates the product, both prices, coupons and promotion codes; trial offers carry trial_days', async () => {
  const s = fakeStripe();
  const out = await run({ offers: offers(), key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.ok(s.db.products.has(PRODUCT_ID));
  assert.deepEqual(s.db.prices.map((x) => [x.lookup_key, x.unit_amount]), [['nekko_pro_monthly', 999], ['nekko_pro_yearly', 9990]]);
  assert.deepEqual(s.db.coupons.get('nekko-test-code'), { id: 'nekko-test-code', percent_off: 7, duration: 'repeating', duration_in_months: 2 });
  assert.equal(s.db.coupons.get('nekko-test-trial').duration, 'once');
  assert.equal(s.db.coupons.get('nekko-test-trial').percent_off, 100);
  assert.equal(s.db.promos.find((x) => x.code === 'TEST-CODE').active, true);
  assert.equal(s.db.promos.find((x) => x.code === 'TEST-OFF').active, false);
  assert.deepEqual(s.db.promos.find((x) => x.code === 'TEST-TRIAL').metadata, { trial_days: '9' });
  assert.equal(s.db.promos.find((x) => x.code === 'TEST-TRIAL').expires_at, String(Math.floor(Date.parse('2099-01-01') / 1000)));
  assert.deepEqual(s.db.promos.find((x) => x.code === 'TEST-CODE').metadata, {});
  assert.equal(out.secrets.STRIPE_PRICE_PRO, 'price_1');
  assert.equal(out.secrets.STRIPE_PRICE_PRO_YEARLY, 'price_2');
  assert.ok(s.log.every((c) => c.auth === `Bearer ${KEY}`));
  assert.ok(!out.lines.join('\n').includes(KEY), 'the key is never printed');
});

test('a second --apply creates nothing and reports the same ids', async () => {
  const s = fakeStripe();
  await run({ offers: offers(), key: KEY, apply: true, fetchImpl: s.fetchImpl });
  const before = s.log.length;
  const again = await run({ offers: offers(), key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.equal(writes(s.log.slice(before)).length, 0);
  assert.equal(again.secrets.STRIPE_PRICE_PRO, 'price_1');
  assert.equal(again.drift, false);
});

test('flipping an offer on updates its promotion code; changing a coupon is reported, never applied', async () => {
  const s = fakeStripe();
  await run({ offers: offers(), key: KEY, apply: true, fetchImpl: s.fetchImpl });
  const flipped = offers();
  flipped.offers[1].active = true;
  await run({ offers: flipped, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.equal(s.db.promos.find((x) => x.code === 'TEST-OFF').active, true);

  const changed = offers();
  changed.offers[0].percentOff = 50;
  const out = await run({ offers: changed, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.equal(out.drift, true);
  assert.equal(s.db.coupons.get('nekko-test-code').percent_off, 7, 'nothing already in Stripe is changed');
});

test('a price that disagrees with the file is reported, not replaced', async () => {
  const s = fakeStripe();
  await run({ offers: offers(), key: KEY, apply: true, fetchImpl: s.fetchImpl });
  const pricier = offers();
  pricier.pro.monthlyCents = 1999;
  const before = s.log.length;
  const out = await run({ offers: pricier, key: KEY, apply: true, fetchImpl: s.fetchImpl });
  assert.equal(out.drift, true);
  assert.match(out.lines.join('\n'), /price nekko_pro_monthly: DIFFERS/);
  assert.equal(writes(s.log.slice(before)).filter((c) => c.path === '/v1/prices').length, 0);
  assert.equal(s.db.prices.length, 2);
});

test('a Stripe error stops the run with its message and never the key', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'Invalid API Key provided' } }) });
  await assert.rejects(() => run({ offers: offers(), key: KEY, apply: true, fetchImpl }), (e) => /Invalid API Key/.test(e.message) && !e.message.includes(KEY));
});
