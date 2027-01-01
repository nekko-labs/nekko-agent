import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import { analyticsConfig, build } from './build-docs.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const analyticsSource = read('apps/website/analytics.js');

class FakeStorage {
  constructor(values = {}, broken = false) {
    this.values = new Map(Object.entries(values));
    this.broken = broken;
  }
  get length() { return this.values.size; }
  getItem(key) { if (this.broken) throw new Error('blocked'); return this.values.get(key) ?? null; }
  setItem(key, value) { if (this.broken) throw new Error('blocked'); this.values.set(key, String(value)); }
  removeItem(key) { if (this.broken) throw new Error('blocked'); this.values.delete(key); }
  key(index) { return [...this.values.keys()][index] ?? null; }
}

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.hidden = false;
    this.id = '';
    this.className = '';
    this.type = '';
    this.rel = '';
    this.href = '';
    this.src = '';
    this.async = false;
    this.crossOrigin = '';
    this._text = '';
  }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  get classList() {
    const el = this;
    const names = () => el.className.split(/\s+/).filter(Boolean);
    const set = (list) => { el.className = list.join(' '); };
    return {
      add: (name) => { if (!names().includes(name)) set([...names(), name]); },
      remove: (name) => set(names().filter((n) => n !== name)),
      toggle: (name, on) => {
        const want = on === undefined ? !names().includes(name) : !!on;
        set(want ? [...names().filter((n) => n !== name), name] : names().filter((n) => n !== name));
        return want;
      },
      contains: (name) => names().includes(name),
    };
  }
  insertBefore(child) { return this.appendChild(child); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((node) => node !== this); }
  setAttribute(name, value = '') { this.attributes.set(name, String(value)); if (name === 'id') this.id = String(value); if (name === 'class') this.className = String(value); }
  getAttribute(name) { if (name === 'id') return this.id || null; if (name === 'class') return this.className || null; return this.attributes.get(name) ?? null; }
  addEventListener(name, fn) { this.listeners.set(name, fn); }
  focus() { this.focused = true; }
  contains(node) { return node === this || this.children.some((child) => child.contains(node)); }
  closest(selector) {
    let node = this;
    while (node) {
      if (selector.split(',').some((part) => node.matches(part.trim()))) return node;
      node = node.parentNode;
    }
    return null;
  }
  matches(selector) {
    if (selector.startsWith('.')) return this.className.split(/\s+/).includes(selector.slice(1));
    if (selector.startsWith('[') && selector.endsWith(']')) return this.attributes.has(selector.slice(1, -1));
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
  set textContent(value) { this._text = String(value); if (value === '') this.children = []; }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  set innerHTML(value) {
    this.children = [];
    if (!String(value).includes('privacy-panel')) return;
    const panel = this.appendChild(new FakeElement('section'));
    panel.className = 'privacy-panel';
    const close = panel.appendChild(new FakeElement('button'));
    close.className = 'privacy-close'; close.setAttribute('data-privacy-close');
    const kicker = panel.appendChild(new FakeElement('p')); kicker.className = 'privacy-kicker';
    const title = panel.appendChild(new FakeElement('h2')); title.id = 'nekko-privacy-title'; title.setAttribute('data-privacy-title');
    const copy = panel.appendChild(new FakeElement('p')); copy.setAttribute('data-privacy-copy');
    const note = panel.appendChild(new FakeElement('p')); note.className = 'privacy-note'; note.setAttribute('data-privacy-note');
    const actions = panel.appendChild(new FakeElement('div')); actions.className = 'privacy-actions'; actions.setAttribute('data-privacy-actions');
    const link = panel.appendChild(new FakeElement('a')); link.className = 'privacy-policy-link'; link.href = '/privacy#website-analytics';
    const manage = this.appendChild(new FakeElement('button')); manage.className = 'privacy-manage'; manage.hidden = true;
  }
}

function fakeDocument() {
  const document = {
    head: new FakeElement('head'),
    body: new FakeElement('body'),
    listeners: new Map(),
    cookie: '',
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (text) => { const node = new FakeElement('#text'); node._text = String(text); return node; },
    // No site header on these pages, so the phone menu's privacy row is not mounted.
    querySelector(selector) { return this.body.querySelector(selector); },
    documentElement: new FakeElement('html'),
    addEventListener(name, fn) { this.listeners.set(name, fn); },
    getElementById(id) { return this.head.querySelector(`#${id}`) || this.body.querySelector(`#${id}`); },
  };
  const scriptParent = new FakeElement('head');
  const anchor = scriptParent.appendChild(new FakeElement('script'));
  document.getElementsByTagName = (name) => name === 'script' ? [anchor] : [];
  const originalMatches = FakeElement.prototype.matches;
  FakeElement.prototype.matches = function (selector) {
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    return originalMatches.call(this, selector);
  };
  document.insertedScripts = scriptParent.children;
  return document;
}

function runAnalytics({ choice, gpc = false, dnt = '0', hostname = 'nekkoagent.com', brokenStorage = false, extraStorage = {} } = {}) {
  const values = { ...extraStorage };
  if (choice) values['nekko-website-analytics-consent-v1'] = choice;
  const localStorage = new FakeStorage(values, brokenStorage);
  const document = fakeDocument();
  const location = { hostname, origin: `https://${hostname}`, href: `https://${hostname}/docs?secret=no#part`, pathname: '/docs' };
  const windowListeners = new Map();
  const window = {
    document,
    navigator: { globalPrivacyControl: gpc, doNotTrack: dnt },
    localStorage,
    location,
    NekkoAnalyticsConfig: { projectToken: 'phc_test_only', apiHost: 'https://us.i.posthog.com' },
    URL,
    addEventListener(name, fn) {
      const listeners = windowListeners.get(name) || [];
      listeners.push(fn);
      windowListeners.set(name, listeners);
    },
    dispatchEvent(event) {
      for (const listener of windowListeners.get(event.type) || []) listener.call(this, event);
    },
  };
  const timers = [];
  const setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  const clearTimeout = () => {};
  // Runs the timers queued so far, and any they queue, in order.
  const flushTimers = () => { while (timers.length) timers.shift().fn(); };
  const context = { window, document, navigator: window.navigator, location, localStorage, Element: FakeElement, URL, console, setTimeout, clearTimeout };
  runInNewContext(analyticsSource, context, { filename: 'analytics.js' });
  return { window, document, localStorage, timers, flushTimers, root: document.body.querySelector('.privacy-controls') };
}

test('deploy analytics config uses the existing public telemetry constants without env vars', () => {
  const telemetry = read('crates/nekkod/src/telemetry.rs');
  const projectToken = /const PROJECT_KEY: &str = "([^"]+)";/.exec(telemetry)?.[1];
  const apiHost = /const HOST: &str = "([^"]+)";/.exec(telemetry)?.[1];
  assert.ok(projectToken?.startsWith('phc_'));
  assert.equal(apiHost, 'https://us.i.posthog.com');
  assert.equal(
    analyticsConfig(),
    `window.NekkoAnalyticsConfig = ${JSON.stringify({ projectToken, apiHost })};\n`,
  );
  assert.doesNotMatch(analyticsConfig(), /secret|private/i);
});

test('all public pages use one consent controller and no Vercel Analytics loader', () => {
  const staticPages = ['index.html', 'beta.html', 'status.html', 'pricing.html', 'privacy.html', 'download.html'];
  for (const page of staticPages) {
    const html = read(`apps/website/${page}`);
    assert.match(html, /analytics-config\.js\?v=1/, page);
    assert.match(html, /analytics\.js\?v=8/, page);
    assert.doesNotMatch(html, /_vercel\/insights|window\.vaq?\s*=/, page);
  }
  const generated = build();
  for (const [path, body] of generated) {
    if (!path.endsWith('.html')) continue;
    assert.match(String(body), /analytics-config\.js\?v=1/, path);
    assert.match(String(body), /analytics\.js\?v=8/, path);
    assert.doesNotMatch(String(body), /_vercel\/insights|window\.vaq?\s*=/, path);
  }
  const design = read('scripts/design-system/page.html');
  assert.match(design, /analytics\.js\?v=8/);
  assert.doesNotMatch(design, /_vercel\/insights|window\.vaq?\s*=/);
});

test('undecided visitors get Keep off and an explicit primary opt-in without loading PostHog', () => {
  const page = runAnalytics();
  assert.equal(page.window.NekkoAnalytics.choice(), 'undecided');
  assert.equal(page.document.insertedScripts.length, 1, 'only the test anchor script exists');
  assert.match(page.root.querySelector('[data-privacy-copy]').textContent, /^Analytics help us understand how people use the site\. We never sell or share this data\.$/);
  assert.equal(page.root.querySelector('.privacy-promise').textContent, 'We never sell or share this data.');
  assert.match(page.root.querySelector('[data-privacy-title]').textContent, /^Help the Nekko team\?/);
  assert.ok(page.root.querySelector('.privacy-title-glyph'), 'the question carries its glyph');
  assert.equal(page.root.querySelector('[data-privacy-note]').hidden, true);
  const actions = page.root.querySelector('[data-privacy-actions]');
  assert.deepEqual(actions.children.map((button) => button.textContent), ['Keep off', 'Yes, enable analytics']);
  assert.deepEqual(actions.children.map((button) => button.className), ['privacy-choice', 'privacy-choice privacy-choice-primary']);
  assert.equal(page.root.querySelector('.privacy-panel').hidden, false);
  actions.children[0].listeners.get('click')();
  assert.equal(page.window.NekkoAnalytics.choice(), 'rejected');
  assert.equal(page.document.insertedScripts.length, 1);
  page.window.NekkoAnalytics.open();
  actions.children[1].listeners.get('click')();
  assert.equal(page.window.NekkoAnalytics.choice(), 'accepted');
  assert.equal(page.document.insertedScripts.length, 2);
});

test('acceptance initializes minimized sessions and vitals, marks consent, and drops revoked events', () => {
  const page = runAnalytics();
  page.window.NekkoAnalytics.accept();
  assert.equal(page.localStorage.getItem('nekko-website-analytics-consent-v1'), 'accepted');
  assert.equal(page.document.insertedScripts.length, 2);
  assert.equal(page.document.insertedScripts[1].src, 'https://us-assets.i.posthog.com/static/array.js');
  const [token, config] = page.window.posthog._i[0];
  assert.equal(token, 'phc_test_only');
  assert.equal(config.opt_out_capturing_by_default, true);
  assert.equal(config.person_profiles, 'never');
  assert.equal(config.capture_pageleave, true);
  assert.equal(config.autocapture, false);
  assert.equal(config.advanced_disable_flags, true);
  assert.equal(config.capture_performance.web_vitals, true);
  assert.deepEqual([...config.capture_performance.web_vitals_allowed_metrics], ['CLS', 'FCP', 'INP', 'LCP']);
  assert.equal(config.capture_performance.network_timing, false);
  assert.equal(config.disable_session_recording, true);
  assert.equal('session_recording' in config, false);
  assert.equal('enable_recording_console_log' in config, false);
  const calls = [];
  config.loaded({
    opt_in_capturing: () => calls.push(['opt-in']),
    opt_out_capturing: () => calls.push(['opt-out']),
    register: (props) => calls.push(['register', props]),
    capture: (event) => calls.push(['capture', event]),
  });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['opt-in'], ['register', { site: 'nekkoagent.com' }], ['capture', '$pageview']]);
  const minimized = config.before_send({
    event: '$web_vitals',
    properties: {
      $current_url: 'https://nekkoagent.com/docs?email=x#token',
      $referrer: 'https://example.com/a?b=c',
      $web_vitals_LCP_event: { url: 'https://nekkoagent.com/docs?email=vital#target', navigationURL: 'https://nekkoagent.com/docs?email=vital', value: 12 },
    },
  });
  assert.equal(minimized.properties.$current_url, 'https://nekkoagent.com/docs');
  assert.equal(minimized.properties.$referrer, 'https://example.com/a');
  assert.equal(minimized.properties.$web_vitals_LCP_event.url, 'https://nekkoagent.com/docs');
  assert.equal(minimized.properties.$web_vitals_LCP_event.navigationURL, 'https://nekkoagent.com/docs');
  assert.equal(minimized.properties.$geoip_disable, true);
  const go = config.before_send({ event: '$pageview', properties: { $current_url: 'https://nekkoagent.com/go/r-abcd1234', $pathname: '/go/r-abcd1234', $referrer: 'https://nekkoagent.com/go/card' } });
  assert.equal(go.properties.$current_url, 'https://nekkoagent.com/go');
  assert.equal(go.properties.$pathname, '/go');
  assert.equal(go.properties.$referrer, 'https://nekkoagent.com/go', 'a discount or referral code never reaches analytics');
  const left = config.before_send({ event: '$pageleave', properties: { $current_url: 'https://nekkoagent.com/go/r-abcd1234', $pathname: '/go/r-abcd1234', $prev_pageview_pathname: '/go/r-abcd1234', $session_entry_pathname: '/go/r-abcd1234', $prev_pageview_duration: 4 } });
  assert.doesNotMatch(JSON.stringify(left), /r-abcd1234/, 'leaving a /go page never sends its code');
  assert.equal(left.properties.$prev_pageview_duration, 4);
  assert.equal(minimized.properties.analytics_consent, 'accepted');
  assert.equal(minimized.properties.analytics_schema_version, 2);
  page.window.NekkoAnalytics.reject();
  assert.equal(config.before_send({ event: 'queued_before_withdrawal', properties: {} }), false);
});

test('rejection and withdrawal stop capture, clear analytics identity and remain reversible', () => {
  const page = runAnalytics({ extraStorage: { ph_old_identity: 'old' } });
  page.window.NekkoAnalytics.reject();
  assert.equal(page.window.NekkoAnalytics.choice(), 'rejected');
  assert.equal(page.window.NekkoAnalytics.capture('must_not_send'), false);
  assert.equal(page.localStorage.getItem('ph_old_identity'), null);
  assert.equal(page.document.insertedScripts.length, 1);
  page.window.NekkoAnalytics.accept();
  assert.equal(page.window.NekkoAnalytics.choice(), 'accepted');
  page.window.NekkoAnalytics.reject();
  assert.equal(page.window.NekkoAnalytics.choice(), 'rejected');
  assert.deepEqual(page.window.posthog.filter((call) => call[0] === 'reset').length, 1);
  assert.equal(page.window.posthog.some((call) => /record/i.test(call[0])), false);
  assert.ok(page.window.posthog.filter((call) => call[0] === 'opt_out_capturing').length >= 1);
});

test('same-page acceptance after withdrawal reactivates the loaded SDK once', () => {
  const page = runAnalytics();
  page.window.NekkoAnalytics.accept();
  const config = page.window.posthog._i[0][1];
  const calls = [];
  const sdk = {
    opt_in_capturing: () => calls.push('opt-in'),
    opt_out_capturing: () => calls.push('opt-out'),
    register: () => calls.push('register'),
    capture: (event) => calls.push(event),
    reset: () => calls.push('reset'),
  };
  page.window.posthog = sdk;
  config.loaded(sdk);
  page.window.NekkoAnalytics.reject();
  page.window.NekkoAnalytics.accept();
  assert.equal(calls.filter((call) => call === 'opt-in').length, 2);
  assert.equal(calls.filter((call) => call === '$pageview').length, 2);
  assert.equal(page.window.NekkoAnalytics.capture('after_reaccept'), true);
  assert.equal(calls.at(-1), 'after_reaccept');
});

test('cross-tab storage withdrawal stops a loaded SDK and rejects later capture', () => {
  const page = runAnalytics({ choice: 'accepted' });
  const config = page.window.posthog._i[0][1];
  const calls = [];
  const sdk = {
    opt_in_capturing: () => calls.push('opt-in'),
    opt_out_capturing: () => calls.push('opt-out'),
    register: () => calls.push('register'),
    capture: (event) => calls.push(event),
    reset: () => calls.push('reset'),
  };
  page.window.posthog = sdk;
  config.loaded(sdk);
  page.localStorage.setItem('nekko-website-analytics-consent-v1', 'rejected');
  page.window.dispatchEvent({
    type: 'storage',
    key: 'nekko-website-analytics-consent-v1',
    newValue: 'rejected',
    storageArea: page.localStorage,
  });
  assert.equal(page.window.NekkoAnalytics.choice(), 'rejected');
  assert.equal(calls.filter((call) => call === 'reset').length, 1);
  assert.equal(calls.filter((call) => call === 'opt-out').length, 1);
  assert.equal(page.window.NekkoAnalytics.capture('after_cross_tab_withdrawal'), false);
});

test('GPC and DNT cancel an earlier acceptance and ask again, without loading the SDK', () => {
  for (const signal of [{ gpc: true }, { dnt: '1' }]) {
    const page = runAnalytics({ choice: 'accepted', extraStorage: { ph_old_identity: 'old' }, ...signal });
    assert.equal(page.window.NekkoAnalytics.choice(), 'undecided');
    assert.equal(page.document.insertedScripts.length, 1);
    assert.equal(page.localStorage.getItem('ph_old_identity'), null);
    assert.match(page.root.querySelector('[data-privacy-title]').textContent, /Help the Nekko team\?/);
    assert.deepEqual(page.root.querySelector('[data-privacy-actions]').children.map((button) => button.textContent), ['Keep off', 'Yes, enable analytics']);
    assert.equal(page.root.querySelector('.privacy-panel').hidden, false);
  }
});

test('with GPC or DNT on, the visitor is still asked and an explicit yes turns analytics on', () => {
  for (const signal of [{ gpc: true }, { dnt: '1' }]) {
    const page = runAnalytics(signal);
    assert.equal(page.window.NekkoAnalytics.choice(), 'undecided');
    assert.match(page.root.querySelector('[data-privacy-title]').textContent, /Help the Nekko team\?/);
    assert.equal(page.document.insertedScripts.length, 1, 'nothing loads before the yes');
    page.window.NekkoAnalytics.accept();
    assert.equal(page.window.NekkoAnalytics.choice(), 'accepted');
    assert.equal(page.localStorage.getItem('nekko-website-analytics-consent-v1'), 'accepted');
    assert.equal(page.localStorage.getItem('nekko-website-analytics-consent-over-signal-v1'), '1');
    page.window.NekkoAnalytics.reject();
    assert.equal(page.window.NekkoAnalytics.choice(), 'rejected');
    assert.equal(page.localStorage.getItem('nekko-website-analytics-consent-over-signal-v1'), null);
    const rejected = runAnalytics({ choice: 'rejected', ...signal });
    assert.equal(rejected.window.NekkoAnalytics.choice(), 'rejected');
    assert.equal(rejected.root.querySelector('.privacy-panel').hidden, true);
  }
});

test('privacy disclosures match consent, session identity, disabled recording, retention and no-sale behavior', () => {
  const policy = read('apps/website/privacy.html');
  for (const claim of [
    /Before you choose, we do not load PostHog/,
    /Global Privacy Control/,
    /Do Not Track/,
    /four Core Web Vitals \(FCP, LCP, INP and CLS\)/,
    /how long you stay on each page and how far you scroll/,
    /random identity and session details/,
    /Session recording is disabled/,
    /84 months/,
    /never sell personal information or share it for cross-context behavioural advertising/,
  ]) assert.match(policy, claim);
  // Every form that records the policy version records the one the page shows, so they never drift.
  const shown = /Version (\d{4}-\d{2}-\d{2}) ·/.exec(policy)?.[1];
  assert.ok(shown, 'privacy.html shows its version');
  for (const form of ['apps/website/site.js', 'apps/website/account/app.js']) {
    assert.match(read(form), new RegExp(`policyVersion: '${shown}'`), form);
  }
  // Desktop and Local Web UI use the same daemon request since #4988.
  assert.match(read('apps/desktop/src/renderer/components/cloud/CloudSignIn.tsx'), /window\.nekko\.waitlistJoin\(/);
  const daemon = read('crates/nekkod/src/feedback.rs');
  assert.match(daemon, /"policyVersion": WAITLIST_POLICY_VERSION,/);
  assert.ok(daemon.includes('const WAITLIST_POLICY_VERSION: &str = "' + shown + '";'));
  // Setup agrees to both documents at once, so it records the newer of the two versions.
  const terms = /Version (\d{4}-\d{2}-\d{2}) ·/.exec(read('apps/website/terms.html'))?.[1];
  assert.ok(terms, 'terms.html shows its version');
  assert.match(read('packages/shared/src/settings.ts'), new RegExp(`ONBOARDING_TERMS_VERSION = '${terms > shown ? terms : shown}'`));
  const css = read('apps/website/privacy-controls.css');
  assert.doesNotMatch(css, /privacy-choice:(?:first|last)-child/);
  assert.match(css, /min-height: 44px/);
});

test('website hosting has no CSP that blocks the PostHog SDK or ingest host', () => {
  const vercel = JSON.parse(read('vercel.json'));
  const policies = vercel.headers.flatMap((rule) =>
    rule.headers.filter((header) => header.key.toLowerCase() === 'content-security-policy')
      .map((header) => ({ source: rule.source, value: header.value })),
  );
  // Signed-in pages (/console, /account, /admin) hold session tokens and must not load analytics.
  // They are exempt from the PostHog host requirement; instead they must deny framing.
  const privateSharePolicies = new Map([
    ['/s/(.*)', /frame-ancestors 'none'/],
    ['/share', /frame-ancestors 'none'/],
    ['/share-frame', /frame-ancestors 'self'/],
  ]);
  const noAnalytics = new Set(['/console', '/account', '/admin', ...privateSharePolicies.keys()]);
  const publicPolicies = policies.filter((policy) => !noAnalytics.has(policy.source));
  for (const [source, framing] of privateSharePolicies) {
    const matching = policies.filter((policy) => policy.source === source);
    assert.equal(matching.length, 1, `${source} must have one Content-Security-Policy`);
    assert.match(matching[0].value, /default-src 'none'/, source);
    assert.match(matching[0].value, framing, source);
    assert.doesNotMatch(matching[0].value, /posthog\.com/i, source);
  }
  for (const policy of publicPolicies) {
    assert.match(policy.value, /script-src[^;]*https:\/\/us-assets\.i\.posthog\.com/);
    assert.match(policy.value, /connect-src[^;]*https:\/\/us\.i\.posthog\.com/);
  }
  // /console has only the frame-ancestors sentinel (no analytics, no other directives).
  assert.deepEqual(policies.filter((policy) => policy.source === '/console').map((policy) => policy.value), ["frame-ancestors 'none'"]);
  // /account must have a strict CSP with frame-ancestors and no analytics host.
  const accountPolicies = policies.filter((policy) => policy.source === '/account');
  assert.ok(accountPolicies.length >= 1, '/account must have a Content-Security-Policy header');
  for (const policy of accountPolicies) {
    assert.match(policy.value, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy.value, /us-assets\.i\.posthog\.com/, '/account CSP must not allow analytics SDK');
    assert.doesNotMatch(policy.value, /us\.i\.posthog\.com/, '/account CSP must not allow analytics ingest');
  }
  // /admin must have a strict CSP with frame-ancestors and no analytics host.
  const adminPolicies = policies.filter((policy) => policy.source === '/admin');
  assert.ok(adminPolicies.length >= 1, '/admin must have a Content-Security-Policy header');
  for (const policy of adminPolicies) {
    assert.match(policy.value, /frame-ancestors 'none'/, '/admin CSP must deny framing');
    assert.doesNotMatch(policy.value, /us-assets\.i\.posthog\.com/, '/admin CSP must not allow analytics SDK');
    assert.doesNotMatch(policy.value, /us\.i\.posthog\.com/, '/admin CSP must not allow analytics ingest');
  }
});

function decodePostHogPayload(buffer) {
  if (!buffer?.length) return [];
  let value;
  const payload = buffer[0] === 0x1f && buffer[1] === 0x8b ? gunzipSync(buffer) : buffer;
  const raw = payload.toString('utf8');
  try {
    value = JSON.parse(raw);
  } catch {
    const form = new URLSearchParams(raw);
    value = Object.fromEntries(form);
  }
  if (typeof value?.data === 'string') {
    let bytes = Buffer.from(value.data, 'base64');
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
    value = JSON.parse(bytes.toString('utf8'));
  }
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.batch)) return value.batch;
  return value?.event ? [value] : [];
}

test('real PostHog SDK emits marked sanitized vitals and handles reacceptance plus cross-tab withdrawal', {
  skip: process.env.NEKKO_VERIFY_REAL_POSTHOG !== '1' && 'set NEKKO_VERIFY_REAL_POSTHOG=1 for isolated intercepted SDK verification',
  timeout: 45_000,
}, async (t) => {
  const { chromium } = await import('playwright');
  const sdkResponse = await fetch('https://us-assets.i.posthog.com/static/array.js');
  assert.equal(sdkResponse.ok, true, `PostHog SDK fetch: ${sdkResponse.status}`);
  const sdkSource = await sdkResponse.text();
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  const configSource = analyticsConfig();
  assert.doesNotMatch(analyticsSource, /opt_out_useragent_filter/);
  const browserAnalyticsSource = analyticsSource.replace(
    'api_host: config.apiHost,',
    'api_host: config.apiHost, opt_out_useragent_filter: true,',
  );
  const testPage = '<!doctype html><html><head><meta charset="utf-8"><title>Analytics test</title></head><body>' +
    '<main><a href="/privacy" data-cta="privacy">Privacy</a></main>' +
    '<script src="/analytics-config.js?v=1" defer></script><script src="/analytics.js?v=8" defer></script>' +
    '</body></html>';

  async function routedContext({ gpc = false, accepted = false } = {}) {
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    });
    const traffic = { assets: [], ingest: [] };
    if (gpc || accepted) {
      await context.addInitScript(({ gpc, accepted }) => {
        if (gpc) Object.defineProperty(navigator, 'globalPrivacyControl', { configurable: true, value: true });
        if (accepted) localStorage.setItem('nekko-website-analytics-consent-v1', 'accepted');
      }, { gpc, accepted });
    }
    await context.route('https://nekkoagent.com/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/analytics.js') return route.fulfill({ contentType: 'text/javascript', body: browserAnalyticsSource });
      if (path === '/analytics-config.js') return route.fulfill({ contentType: 'text/javascript', body: configSource });
      if (path === '/privacy-controls.css') return route.fulfill({ contentType: 'text/css', body: read('apps/website/privacy-controls.css') });
      return route.fulfill({ contentType: 'text/html', body: testPage });
    });
    await context.route('https://us-assets.i.posthog.com/**', async (route) => {
      const url = route.request().url();
      traffic.assets.push(url);
      if (new URL(url).pathname === '/static/array.js') {
        await route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: sdkSource });
      } else {
        await route.continue();
      }
    });
    await context.route('https://us.i.posthog.com/**', async (route) => {
      const request = route.request();
      traffic.ingest.push({
        url: request.url(),
        method: request.method(),
        body: request.postDataBuffer(),
      });
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"status":1}' });
    });
    return { context, traffic };
  }

  const eventsFrom = (traffic) => traffic.ingest.flatMap((request) => decodePostHogPayload(request.body));
  const waitFor = async (predicate, label) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(`timed out waiting for ${label}`);
  };

  const run = await routedContext();
  t.after(() => run.context.close());
  const page = await run.context.newPage();
  const browserDiagnostics = [];
  page.on('console', (message) => browserDiagnostics.push(`console:${message.type()}:${message.text()}`));
  page.on('pageerror', (error) => browserDiagnostics.push(`pageerror:${error.message}`));
  await page.goto('https://nekkoagent.com/?campaign=private#hero');
  await page.waitForTimeout(300);
  assert.equal(run.traffic.assets.length, 0, 'SDK is not requested before consent');
  assert.equal(run.traffic.ingest.length, 0, 'no ingestion request is made before consent');

  await page.getByRole('button', { name: 'Yes, enable analytics' }).click();
  try {
    await waitFor(() => eventsFrom(run.traffic).filter((event) => event.event === '$pageview').length >= 1, 'first real SDK pageview');
    await waitFor(() => run.traffic.assets.some((url) => /web-vitals[^/]*\.js/.test(new URL(url).pathname)), 'web-vitals SDK extension');
  } catch (error) {
    console.error(JSON.stringify({ assets: run.traffic.assets, ingest: run.traffic.ingest.map((request) => ({ url: request.url, method: request.method, body: request.body?.toString('utf8').slice(0, 500) })), browserDiagnostics }, null, 2));
    throw error;
  }
  await page.waitForTimeout(300);
  assert.equal(eventsFrom(run.traffic).filter((event) => event.event === '$pageview').length, 1, 'initial consent emits one pageview');
  assert.equal(run.traffic.ingest.some((request) => /\/(?:flags|decide)\//.test(new URL(request.url).pathname)), false, 'advanced_disable_flags prevents remote flag loading');

  await page.goto('https://nekkoagent.com/privacy?email=hidden#rights');
  await waitFor(() => eventsFrom(run.traffic).filter((event) => event.event === '$pageview').length >= 2, 'second real SDK pageview');
  await waitFor(() => eventsFrom(run.traffic).some((event) => event.event === '$web_vitals'), 'real web-vitals payload');
  await page.waitForTimeout(300);

  const navigatedEvents = eventsFrom(run.traffic);
  const pageviews = navigatedEvents.filter((event) => event.event === '$pageview');
  assert.equal(pageviews.length, 2, 'each full navigation emits exactly one pageview');
  assert.ok(pageviews[0].properties.$session_id, 'first pageview has a session id');
  assert.equal(pageviews[1].properties.$session_id, pageviews[0].properties.$session_id, 'session id persists across navigation');
  assert.equal(pageviews[1].properties.distinct_id, pageviews[0].properties.distinct_id, 'anonymous identity persists across navigation');
  assert.deepEqual(pageviews.map((event) => event.properties.$current_url), [
    'https://nekkoagent.com/',
    'https://nekkoagent.com/privacy',
  ]);
  for (const event of navigatedEvents) {
    assert.equal(event.properties.analytics_consent, 'accepted', `${event.event} has the consent marker`);
    assert.equal(event.properties.analytics_schema_version, 2, `${event.event} has schema version 2`);
  }
  const vital = navigatedEvents.find((event) => event.event === '$web_vitals');
  const vitalMetrics = Object.entries(vital.properties)
    .filter(([key, value]) => /^\$web_vitals_[A-Z0-9]+_event$/.test(key) && value);
  assert.ok(vitalMetrics.length > 0, 'the real vital payload includes nested metric details');
  for (const [key, value] of vitalMetrics) {
    if (typeof value.url === 'string') assert.doesNotMatch(value.url, /[?#]/, `${key}.url is path-only`);
    if (typeof value.navigationURL === 'string') assert.doesNotMatch(value.navigationURL, /[?#]/, `${key}.navigationURL is path-only`);
  }
  assert.equal(navigatedEvents.some((event) => event.event === '$snapshot'), false, 'no recording event is sent');

  const beforeWithdrawal = run.traffic.ingest.length;
  const afterWithdrawalCapture = await page.evaluate(() => {
    window.NekkoAnalytics.reject();
    return window.NekkoAnalytics.capture('must_not_send');
  });
  assert.equal(afterWithdrawalCapture, false);
  assert.equal(await page.evaluate(() => window.posthog.config.before_send({ event: 'queued_before_withdrawal', properties: {} })), false);
  await page.waitForTimeout(500);
  const withdrawalLaterRequests = run.traffic.ingest.length - beforeWithdrawal;
  assert.equal(withdrawalLaterRequests, 0, 'withdrawal sends no later request');
  assert.equal(await page.evaluate(() => localStorage.getItem('nekko-website-analytics-consent-v1')), 'rejected');
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('ph_') || key.startsWith('__ph'))), false);
  assert.equal((await run.context.cookies()).some((cookie) => cookie.name.startsWith('ph_') || cookie.name.startsWith('__ph')), false);

  const reacceptedCapture = await page.evaluate(() => {
    window.NekkoAnalytics.accept();
    return window.NekkoAnalytics.capture('after_reaccept');
  });
  assert.equal(reacceptedCapture, true);
  await waitFor(() => eventsFrom(run.traffic).some((event) => event.event === 'after_reaccept'), 'capture after same-page reacceptance');
  await page.waitForTimeout(300);
  const reacceptedEvents = eventsFrom(run.traffic);
  assert.equal(reacceptedEvents.filter((event) => event.event === '$pageview').length, 3, 'reacceptance emits one fresh pageview, not duplicates');
  const afterReaccept = reacceptedEvents.find((event) => event.event === 'after_reaccept');
  assert.equal(afterReaccept.properties.analytics_consent, 'accepted');
  assert.equal(afterReaccept.properties.analytics_schema_version, 2);

  const crossTab = await routedContext({ accepted: true });
  t.after(() => crossTab.context.close());
  const firstTab = await crossTab.context.newPage();
  const secondTab = await crossTab.context.newPage();
  await firstTab.goto('https://nekkoagent.com/');
  await waitFor(() => eventsFrom(crossTab.traffic).filter((event) => event.event === '$pageview').length >= 1, 'first cross-tab pageview');
  await secondTab.goto('https://nekkoagent.com/pricing?plan=private#buy');
  await waitFor(() => eventsFrom(crossTab.traffic).filter((event) => event.event === '$pageview').length >= 2, 'second cross-tab pageview');
  await firstTab.evaluate(() => window.NekkoAnalytics.reject());
  await waitFor(async () => await secondTab.evaluate(() => window.NekkoAnalytics.choice()) === 'rejected', 'cross-tab withdrawal propagation');
  await secondTab.waitForTimeout(300);
  const beforeCrossTabCapture = crossTab.traffic.ingest.length;
  const afterCrossTabCapture = await secondTab.evaluate(() => window.NekkoAnalytics.capture('must_not_send_cross_tab'));
  assert.equal(afterCrossTabCapture, false);
  await secondTab.waitForTimeout(300);
  const crossTabLaterRequests = crossTab.traffic.ingest.length - beforeCrossTabCapture;
  assert.equal(crossTabLaterRequests, 0, 'withdrawn sibling tab sends no later request');

  const blocked = await routedContext({ gpc: true, accepted: true });
  t.after(() => blocked.context.close());
  const blockedPage = await blocked.context.newPage();
  await blockedPage.goto('https://nekkoagent.com/');
  await blockedPage.waitForTimeout(500);
  assert.equal(await blockedPage.evaluate(() => window.NekkoAnalytics.choice()), 'undecided');
  assert.equal(blocked.traffic.assets.length, 0, 'GPC prevents the SDK request despite an earlier acceptance');
  assert.equal(blocked.traffic.ingest.length, 0, 'GPC prevents ingestion despite an earlier acceptance');
  // Asked again, an explicit yes over the signal turns analytics on.
  await blockedPage.evaluate(() => window.NekkoAnalytics.accept());
  await waitFor(() => eventsFrom(blocked.traffic).some((event) => event.event === '$pageview'), 'pageview after a yes over GPC');

  // Playwright cannot intercept an unload beacon, so send it as a fetch and fire the unload event by hand.
  const leaving = await routedContext({ accepted: true });
  t.after(() => leaving.context.close());
  await leaving.context.addInitScript(() => {
    navigator.sendBeacon = (url, body) => { void fetch(url, { method: 'POST', body }); return true; };
  });
  const leavingPage = await leaving.context.newPage();
  await leavingPage.goto('https://nekkoagent.com/go/r-abcd1234');
  await waitFor(() => eventsFrom(leaving.traffic).some((event) => event.event === '$pageview'), 'pageview before leaving');
  await leavingPage.evaluate(() => window.dispatchEvent(new Event('onpagehide' in window ? 'pagehide' : 'unload')));
  await waitFor(() => eventsFrom(leaving.traffic).some((event) => event.event === '$pageleave'), 'pageleave on leaving');
  const leavingEvents = eventsFrom(leaving.traffic);
  const leaves = leavingEvents.filter((event) => event.event === '$pageleave');
  assert.equal(leaves.length, 1, 'leaving emits one pageleave');
  assert.equal(leaves[0].properties.$session_id, leavingEvents.find((event) => event.event === '$pageview').properties.$session_id);
  assert.equal(leaves[0].properties.$prev_pageview_pathname, '/go');
  assert.ok(leaves[0].properties.$prev_pageview_duration > 0, 'pageleave carries time on page');
  assert.equal(leaves[0].properties.analytics_consent, 'accepted');
  assert.doesNotMatch(JSON.stringify(leavingEvents), /r-abcd1234/, 'a /go code never leaves the browser');

  const evidenceDir = new URL('../.shots/consented-analytics/after/', import.meta.url);
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(new URL('real-sdk-ingestion.json', evidenceDir), JSON.stringify({
    sdkUrl: 'https://us-assets.i.posthog.com/static/array.js',
    sdkBytes: Buffer.byteLength(sdkSource),
    sdkExtensions: run.traffic.assets.filter((url) => /web-vitals[^/]*\.js/.test(new URL(url).pathname)),
    preConsent: { sdkRequests: 0, ingestRequests: 0 },
    productionIngestionRequestsAllowedThrough: 0,
    initialNavigationPageviews: pageviews.map((event) => ({
      event: event.event,
      currentUrl: event.properties.$current_url,
      analyticsConsent: event.properties.analytics_consent,
      analyticsSchemaVersion: event.properties.analytics_schema_version,
      hasSessionId: Boolean(event.properties.$session_id),
      sameSessionAsFirst: event.properties.$session_id === pageviews[0].properties.$session_id,
      sameAnonymousIdentityAsFirst: event.properties.distinct_id === pageviews[0].properties.distinct_id,
    })),
    vital: {
      event: vital.event,
      currentUrl: vital.properties.$current_url,
      analyticsConsent: vital.properties.analytics_consent,
      analyticsSchemaVersion: vital.properties.analytics_schema_version,
      metrics: Object.fromEntries(vitalMetrics.map(([key, value]) => [key, {
        name: value.name,
        value: value.value,
        rating: value.rating,
        url: value.url,
      }])),
    },
    remoteFlagRequests: run.traffic.ingest.filter((request) => /\/(?:flags|decide)\//.test(new URL(request.url).pathname)).length,
    recordingEvents: reacceptedEvents.filter((event) => event.event === '$snapshot').length,
    withdrawal: {
      laterRequests: withdrawalLaterRequests,
      captureAccepted: afterWithdrawalCapture,
      queuedEventAcceptedByBeforeSend: false,
    },
    samePageReacceptance: {
      captureAccepted: reacceptedCapture,
      totalPageviews: reacceptedEvents.filter((event) => event.event === '$pageview').length,
    },
    crossTabWithdrawal: { laterRequests: crossTabLaterRequests, captureAccepted: afterCrossTabCapture },
    gpc: { sdkRequests: blocked.traffic.assets.length, ingestRequests: blocked.traffic.ingest.length },
  }, null, 2) + '\n');
});

test('accepting thanks the visitor once, for four seconds, while the corner button waits', () => {
  const page = runAnalytics();
  page.window.NekkoAnalytics.accept();
  const thanks = page.root.querySelector('.privacy-thanks');
  assert.equal(thanks?.textContent, 'Thank you!');
  assert.equal(thanks.getAttribute('role'), 'status');
  assert.equal(page.root.querySelector('.privacy-manage').hidden, true, 'the thank-you holds the corner');
  assert.deepEqual(page.timers.map((timer) => timer.ms), [4000]);
  page.flushTimers();
  assert.equal(page.root.querySelector('.privacy-thanks'), null);
  assert.equal(page.root.querySelector('.privacy-manage').hidden, false);
  // Keeping analytics off says nothing.
  const off = runAnalytics();
  off.window.NekkoAnalytics.reject();
  assert.equal(off.root.querySelector('.privacy-thanks'), null);
});
