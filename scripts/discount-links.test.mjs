// Discount links on nekkoagent.com (#3935): /go/<code> remembers a good code
// in the visitor's browser, falls back for a bad one, and the pricing page
// shows the remembered offer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const catalog = JSON.parse(read('packages/shared/src/plan-catalog.json'));

const storage = (broken = false) => {
  const m = new Map();
  return {
    getItem: (k) => { if (broken) throw new Error('blocked'); return m.get(k) ?? null; },
    setItem: (k, v) => { if (broken) throw new Error('blocked'); m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    m,
  };
};
const load = (file, extra = {}) => {
  const window = { ...extra };
  runInNewContext(read(file), { window, Intl, Promise, Date, console });
  return window;
};
const { NekkoOffers: offers } = load('apps/website/offers.js');
const day = 86400000;
const now = new Date('2026-12-02T00:00:00Z');

test('codes are normalized and read from the /go path', () => {
  assert.equal(offers.normalize('  CARD '), 'card');
  assert.equal(offers.normalize('../x'), null);
  assert.equal(offers.normalize('a'), null);
  assert.equal(offers.codeFromPath('/go/Card'), 'card');
  assert.equal(offers.codeFromPath('/go/card/'), 'card');
  assert.equal(offers.codeFromPath('/go/%E0%A4%A'), null);
  assert.equal(offers.codeFromPath('/pricing'), null);
});

test('resolve: live offers, referral links, and graceful fallbacks', () => {
  assert.equal(offers.resolve(catalog, 'card', now).status, 'offer');
  assert.equal(offers.resolve(catalog, 'founder', now).offer.percentOff, 40);
  assert.equal(offers.resolve(catalog, 'show-hn', now).status, 'inactive');
  assert.equal(offers.resolve(catalog, 'nope', now).status, 'unknown');
  assert.equal(offers.resolve(catalog, 'r-abcd1234', now).status, 'referral');
  assert.equal(offers.resolve(catalog, 'r-', now).status, 'unknown');
  const expiring = { billing: { ...catalog.billing, offers: [{ ...catalog.billing.offers[1], expires: '2026-12-01T00:00:00Z' }] } };
  assert.equal(offers.resolve(expiring, 'card', now).status, 'expired');
  assert.equal(offers.resolve({}, 'card', now).status, 'unknown');
});

test('the remembered code lasts 30 days, then is forgotten', () => {
  const s = storage();
  assert.equal(offers.save(s, 'card', now), true);
  assert.equal(offers.read(s, new Date(now.getTime() + 29 * day)), 'card');
  assert.equal(offers.read(s, new Date(now.getTime() + 31 * day)), null);
  assert.equal(s.m.size, 0, 'an expired code is removed');
  offers.save(s, 'card', now);
  offers.clear(s);
  assert.equal(offers.read(s, now), null);
  assert.equal(offers.save(s, '../bad', now), false);
  assert.equal(offers.save(storage(true), 'card', now), false, 'blocked storage is not an error');
  assert.equal(offers.read(storage(true), now), null);
});

const page = () => {
  const host = { innerHTML: '' };
  return { host, querySelector: (s) => (s === '[data-go]' ? host : null) };
};
const fetchCatalog = (ok = true) => () => Promise.resolve({ ok, json: () => Promise.resolve(catalog) });

test('/go/card remembers the code and offers the app link', async () => {
  const s = storage();
  const doc = page();
  const win = load('apps/website/offers.js', {});
  const go = load('apps/website/go.js', { NekkoOffers: win.NekkoOffers });
  const result = await go.NekkoGo.run({ NekkoOffers: win.NekkoOffers, location: { pathname: '/go/CARD' }, localStorage: s, document: doc }, fetchCatalog());
  assert.equal(result.status, 'offer');
  assert.equal(offers.read(s, new Date()), 'card');
  assert.match(doc.host.innerHTML, /First month free/);
  assert.match(doc.host.innerHTML, /nekko-agent:\/\/offer\?code=card/);
});

test('/go with an unknown, inactive or malformed code saves nothing and falls back', async () => {
  const go = load('apps/website/go.js', { NekkoOffers: offers });
  for (const path of ['/go/nope', '/go/show-hn', '/go/..%2Fx']) {
    const s = storage();
    const doc = page();
    const result = await go.NekkoGo.run({ NekkoOffers: offers, location: { pathname: path }, localStorage: s, document: doc }, fetchCatalog());
    assert.notEqual(result.status, 'offer', path);
    assert.equal(s.m.size, 0, path);
    assert.match(doc.host.innerHTML, /not active/, path);
    assert.doesNotMatch(doc.host.innerHTML, /nekko-agent:\/\//, path);
  }
  // No catalog (offline): still a page, still nothing saved.
  const s = storage();
  const doc = page();
  await go.NekkoGo.run({ NekkoOffers: offers, location: { pathname: '/go/card' }, localStorage: s, document: doc }, () => Promise.reject(new Error('offline')));
  assert.equal(s.m.size, 0);
});

test('/go/r-<code> remembers a friend invite', async () => {
  const go = load('apps/website/go.js', { NekkoOffers: offers });
  const s = storage();
  const doc = page();
  const result = await go.NekkoGo.run({ NekkoOffers: offers, location: { pathname: '/go/r-abcd1234' }, localStorage: s, document: doc }, fetchCatalog());
  assert.equal(result.status, 'referral');
  assert.equal(offers.read(s, new Date()), 'r-abcd1234');
  assert.match(doc.host.innerHTML, /first 30 days/);
});

test('the pricing page shows the remembered offer, and forgets it on request', () => {
  const s = storage();
  offers.save(s, 'founder', new Date());
  const { NekkoPricing } = load('apps/website/pricing.js', { NekkoOffers: offers, localStorage: s });
  let click;
  const host = { hidden: true, innerHTML: '', querySelector: () => ({ addEventListener: (_e, f) => { click = f; } }) };
  const doc = { querySelector: (sel) => (sel === '[data-offer]' ? host : null) };
  const win = { NekkoOffers: offers, localStorage: s };
  assert.equal(NekkoPricing.showOffer(doc, catalog, win).status, 'offer');
  assert.equal(host.hidden, false);
  assert.match(host.innerHTML, /40% off your first year/);
  click();
  assert.equal(host.hidden, true);
  assert.equal(offers.read(s, new Date()), null);

  // An inactive code left in storage shows nothing and is dropped.
  offers.save(s, 'show-hn', new Date());
  const host2 = { hidden: true, innerHTML: '', querySelector: () => null };
  assert.equal(NekkoPricing.showOffer({ querySelector: () => host2 }, catalog, win), null);
  assert.equal(host2.hidden, true);
  assert.equal(offers.read(s, new Date()), null);
});

test('the site serves /go/<code> from the one page, without indexing or analytics', () => {
  const vercel = JSON.parse(read('vercel.json'));
  assert.ok(vercel.rewrites.some((r) => r.source === '/go/:code' && r.destination === '/go'));
  assert.match(read('apps/website/go.html'), /<meta name="robots" content="noindex"/);
  assert.match(read('apps/website/robots.txt'), /Disallow: \/go\//);
  assert.match(read('apps/website/privacy.html'), /nekkoagent\.com\/go\//);
  assert.doesNotMatch(read('apps/website/sitemap.xml'), /\/go/);
});
