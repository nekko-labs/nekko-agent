// Discount links on nekkoagent.com: /go/<code> asks the Cloud API whether the
// code is valid, remembers a good one in the visitor's browser, falls back for a
// bad one, and the pricing page shows the remembered offer in the API's words.
// The codes and offer text here are made up; the site holds none of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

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
  runInNewContext(read(file), { window, Intl, Promise, Date, encodeURIComponent, console });
  return window;
};
const { NekkoOffers: offers } = load('apps/website/offers.js');
const day = 86400000;
const now = new Date('2030-01-01T00:00:00Z');

/** A stand-in Cloud API: answers /v1/offers/<code> from a table of valid codes. */
const api = (valid, seen = []) => (url) => {
  seen.push(String(url));
  const code = decodeURIComponent(String(url).split('/v1/offers/')[1] ?? '');
  const hit = valid[code];
  return Promise.resolve(hit ? { ok: true, json: () => Promise.resolve(hit) } : { ok: false, json: () => Promise.reject(new Error('404')) });
};
const VALID = {
  'test-code': { valid: true, kind: 'offer', title: 'Test offer', detail: 'a made-up detail' },
  'r-abcd2345': { valid: true, kind: 'referral', title: 'A friend invited you', detail: '5 days of Pro free' },
};

test('codes are normalized and read from the /go path', () => {
  assert.equal(offers.normalize('  TEST-CODE '), 'test-code');
  assert.equal(offers.normalize('../x'), null);
  assert.equal(offers.normalize('a'), null);
  assert.equal(offers.codeFromPath('/go/Test-Code'), 'test-code');
  assert.equal(offers.codeFromPath('/go/test-code/'), 'test-code');
  assert.equal(offers.codeFromPath('/go/%E0%A4%A'), null);
  assert.equal(offers.codeFromPath('/pricing'), null);
});

test('check asks the API and trusts only a valid answer', async () => {
  const seen = [];
  assert.deepEqual(JSON.parse(JSON.stringify(await offers.check(api(VALID, seen), 'TEST-CODE'))), { title: 'Test offer', detail: 'a made-up detail', kind: 'offer' });
  assert.match(seen[0], /\/v1\/offers\/test-code$/);
  assert.equal((await offers.check(api(VALID), 'r-abcd2345')).kind, 'referral');
  assert.equal(await offers.check(api(VALID), 'nope'), null);
  assert.equal(await offers.check(api({ x: { valid: false } }), 'x'), null);
  assert.equal(await offers.check(api({ bad: { valid: true } }), 'bad'), null, 'an answer without a title is not an offer');
  assert.equal(await offers.check(() => Promise.reject(new Error('offline')), 'test-code'), null);
  const asked = [];
  assert.equal(await offers.check(api(VALID, asked), '../x'), null);
  assert.equal(asked.length, 0, 'a malformed code never reaches the API');
});

test('the remembered code lasts 30 days, then is forgotten', () => {
  const s = storage();
  assert.equal(offers.save(s, 'test-code', now), true);
  assert.equal(offers.read(s, new Date(now.getTime() + 29 * day)), 'test-code');
  assert.equal(offers.read(s, new Date(now.getTime() + 31 * day)), null);
  assert.equal(s.m.size, 0, 'an expired code is removed');
  offers.save(s, 'test-code', now);
  offers.clear(s);
  assert.equal(offers.read(s, now), null);
  assert.equal(offers.save(s, '../bad', now), false);
  assert.equal(offers.save(storage(true), 'test-code', now), false, 'blocked storage is not an error');
  assert.equal(offers.read(storage(true), now), null);
});

const page = () => {
  const host = { innerHTML: '' };
  return { host, querySelector: (s) => (s === '[data-go]' ? host : null) };
};
const goWindow = (path, s, doc) => ({ NekkoOffers: offers, location: { pathname: path }, localStorage: s, document: doc });

test('/go/<code> remembers a valid code, shows the API\'s words and offers the app link', async () => {
  const s = storage();
  const doc = page();
  const go = load('apps/website/go.js', { NekkoOffers: offers });
  const offer = await go.NekkoGo.run(goWindow('/go/TEST-CODE', s, doc), api(VALID));
  assert.equal(offer.title, 'Test offer');
  assert.equal(offers.read(s, new Date()), 'test-code');
  assert.match(doc.host.innerHTML, /Test offer/);
  assert.match(doc.host.innerHTML, /a made-up detail/);
  assert.match(doc.host.innerHTML, /nekko-agent:\/\/offer\?code=test-code/);
});

test('/go with an unknown, ended or malformed code saves nothing and falls back', async () => {
  const go = load('apps/website/go.js', { NekkoOffers: offers });
  for (const path of ['/go/nope', '/go/ended', '/go/..%2Fx']) {
    const s = storage();
    const doc = page();
    assert.equal(await go.NekkoGo.run(goWindow(path, s, doc), api(VALID)), null, path);
    assert.equal(s.m.size, 0, path);
    assert.match(doc.host.innerHTML, /not active/, path);
    assert.doesNotMatch(doc.host.innerHTML, /nekko-agent:\/\//, path);
  }
  // The API cannot be reached (or billing is off): still a page, nothing saved.
  const s = storage();
  const doc = page();
  await go.NekkoGo.run(goWindow('/go/test-code', s, doc), () => Promise.reject(new Error('offline')));
  assert.equal(s.m.size, 0);
  assert.match(doc.host.innerHTML, /not active/);
});

test('/go/r-<code> remembers a friend invite when the API knows it', async () => {
  const go = load('apps/website/go.js', { NekkoOffers: offers });
  const s = storage();
  const doc = page();
  const offer = await go.NekkoGo.run(goWindow('/go/r-abcd2345', s, doc), api(VALID));
  assert.equal(offer.kind, 'referral');
  assert.equal(offers.read(s, new Date()), 'r-abcd2345');
  assert.match(doc.host.innerHTML, /5 days of Pro free/);
});

test('the pricing page shows the remembered offer from the API, and forgets it on request', async () => {
  const s = storage();
  offers.save(s, 'test-code', new Date());
  const { NekkoPricing } = load('apps/website/pricing.js', { NekkoOffers: offers, localStorage: s });
  let click;
  const host = { hidden: true, innerHTML: '', querySelector: () => ({ addEventListener: (_e, f) => { click = f; } }) };
  const doc = { querySelector: (sel) => (sel === '[data-offer]' ? host : null) };
  const win = { NekkoOffers: offers, localStorage: s };
  assert.equal((await NekkoPricing.showOffer(doc, win, api(VALID))).title, 'Test offer');
  assert.equal(host.hidden, false);
  assert.match(host.innerHTML, /Test offer: a made-up detail/);
  click();
  assert.equal(host.hidden, true);
  assert.equal(offers.read(s, new Date()), null);

  // A code the API no longer honours shows nothing and is dropped.
  offers.save(s, 'ended', new Date());
  const host2 = { hidden: true, innerHTML: '', querySelector: () => null };
  assert.equal(await NekkoPricing.showOffer({ querySelector: () => host2 }, win, api(VALID)), null);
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

test('the public site and catalog carry no prices, codes or terms', () => {
  const catalog = JSON.parse(read('packages/shared/src/plan-catalog.json'));
  assert.equal('billing' in catalog, false);
  for (const f of ['apps/website/go.js', 'apps/website/go.html', 'apps/website/offers.js', 'apps/website/pricing.js', 'apps/website/pricing.html']) {
    assert.doesNotMatch(read(f), /\$\d+\s*(\/|a )?(mo|month|year)|\b\d+% off\b|first month free/i, f);
  }
});
