/**
 * Headless visual evidence for the one-step trial start on /account.
 *
 *   node scripts/trial-start-evidence.mjs --out .shots/trial-start/after
 *   node scripts/trial-start-evidence.mjs --root <dir with a website checkout> --out .shots/trial-start/before
 *
 * Serves apps/website (or --root) on loopback and answers every API and sign-in
 * request itself through Playwright routes, so nothing leaves the machine. The
 * data is placeholder only (no real price, trial length or offer). Runs in
 * Playwright's bundled Chromium, headless, in isolated contexts, and closes it.
 * It also measures the phone layout: no horizontal scroll at 360px, and every
 * control at least 48px tall.
 */
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const root = resolve(opt('--root', fileURLToPath(new URL('../apps/website/', import.meta.url))));
const outDir = resolve(opt('--out', '.shots/trial-start/after'));

const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
function candidates(p) { if (p.endsWith('/')) return [`${p}index.html`]; if (extname(p)) return [p]; return [`${p}.html`, `${p}/index.html`, p]; }
function serve() {
  const inside = root.endsWith(sep) ? root : root + sep;
  return createServer(async (req, res) => {
    for (const p of candidates(decodeURIComponent(new URL(req.url, 'http://x').pathname))) {
      const abs = resolve(root, '.' + p);
      if (!abs.startsWith(inside)) { res.writeHead(403).end(); return; }
      try { const buf = await readFile(abs); res.writeHead(200, { 'Content-Type': types[extname(abs)] || 'application/octet-stream' }).end(buf); return; } catch { /* next */ }
    }
    res.writeHead(404).end('Not found');
  });
}

// Placeholder numbers only.
const EMAIL = 'user@example.com';
const free = {
  mode: 'simulated', plan: 'free', status: 'none', interval: null, trialEndsAt: null, currentPeriodEnd: null,
  cancelAtPeriodEnd: false, paymentMethod: null, billingDetails: null, upcomingInvoice: null,
  earlyCardBonusAvailable: false, earlyCardBonusDays: 3, trialDays: 7, trialDaysWithMethod: 10,
  wallets: ['apple_pay', 'google_pay'], prices: { monthly: 100, yearly: 1000, currency: 'usd' }, display: null,
  requiresWithdrawalWaiver: false, withdrawal: null,
};
const euFree = {
  ...free, requiresWithdrawalWaiver: true,
  display: {
    monthly: { amountMinor: 120, currency: 'eur', taxIncluded: true, taxLabel: 'incl. 20% VAT' },
    yearly: { amountMinor: 1200, currency: 'eur', taxIncluded: true, taxLabel: 'incl. 20% VAT' },
  },
};

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const json = (route, body, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function routes(page, billing, { decline = false } = {}) {
  // Routes registered later win, so the catch-all that blocks everything off-machine goes first.
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  // On loopback the page calls its own origin for the API and the sign-in provider.
  await page.route(/nekko-agent-api\.fly\.dev|mock\.supabase\.co|127\.0\.0\.1:\d+\/(v1|auth\/v1)\//, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (u.pathname.endsWith('/cloud/availability')) return json(route, { signups: 'open' });
    if (u.pathname.endsWith('/auth/config')) return json(route, { supabaseUrl: 'https://mock.supabase.co', supabaseAnonKey: 'mock', providers: [] });
    if (u.pathname.endsWith('/auth/v1/otp')) return json(route, {});
    if (u.pathname.endsWith('/auth/v1/verify')) return json(route, { access_token: 'mock' });
    if (u.pathname.endsWith('/v1/auth/session')) return json(route, { token: 'mock', account: { id: 'u1', email: EMAIL, plan: 'free', canSync: true } }, 201);
    if (u.pathname.endsWith('/v1/billing/plans')) {
      // The read-only price preview for a country (placeholder numbers).
      const country = u.searchParams.get('country');
      const incl = ['DE', 'FR', 'GB'].includes(country);
      const one = (n) => ({ amountMinor: incl ? Math.round(n * 1.2) : n, currency: incl ? 'eur' : 'usd', taxIncluded: incl, taxLabel: incl ? 'incl. 20% VAT' : '' });
      return json(route, { plans: [], country, display: { monthly: one(100), yearly: one(1000) }, requiresWithdrawalWaiver: incl });
    }
    if (u.pathname.endsWith('/v1/billing/account')) return json(route, billing);
    if (u.pathname.endsWith('/v1/billing/trial') && req.method() === 'POST') {
      const body = req.postDataJSON();
      if (decline) return json(route, { error: 'payment-method-declined' }, 402);
      const days = body.method ? 10 : 7;
      const wallet = body.method?.startsWith('apple') ? 'apple_pay' : body.method?.startsWith('google') ? 'google_pay' : null;
      return json(route, {
        trialEndsAt: new Date(Date.now() + days * 864e5).toISOString(), interval: body.interval, trialDays: days,
        bonusDaysGranted: body.method ? 3 : 0,
        paymentMethod: body.method ? { brand: wallet ? 'Visa' : 'Visa', last4: wallet ? '1881' : '4242', expMonth: 12, expYear: 2029, wallet } : null,
      }, 201);
    }
    return json(route, {});
  });
}

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const APPLE_PAY = 'window.ApplePaySession = function(){}; window.ApplePaySession.canMakePayments = function(){ return true; };';

const devices = {
  iphone: { viewport: { width: 390, height: 844 }, userAgent: IPHONE_UA, deviceScaleFactor: 2, isMobile: true, hasTouch: true, init: APPLE_PAY },
  android: { viewport: { width: 390, height: 844 }, userAgent: ANDROID_UA, deviceScaleFactor: 2, isMobile: true, hasTouch: true, init: '' },
  narrow: { viewport: { width: 360, height: 740 }, userAgent: ANDROID_UA, deviceScaleFactor: 2, isMobile: true, hasTouch: true, init: '' },
  mac: { viewport: { width: 1280, height: 800 }, userAgent: MAC_UA, deviceScaleFactor: 1, isMobile: false, hasTouch: false, init: APPLE_PAY },
};

async function open(browser, base, device, theme, billing, { query = '', decline = false } = {}) {
  const d = devices[device];
  const ctx = await browser.newContext({ viewport: d.viewport, userAgent: d.userAgent, deviceScaleFactor: d.deviceScaleFactor, isMobile: d.isMobile, hasTouch: d.hasTouch, colorScheme: theme === 'dusk' ? 'dark' : 'light', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  if (d.init) await page.addInitScript(d.init);
  await routes(page, billing, { decline });
  if (process.env.DEBUG_EVIDENCE) { page.on('console', (m) => console.log('  [console]', m.text())); page.on('requestfailed', (r) => console.log('  [failed]', r.url(), r.failure()?.errorText)); }
  await page.goto(`${base}/account${query}`);
  if (theme === 'dusk') await page.evaluate(() => document.documentElement.setAttribute('data-ds-theme', 'dusk'));
  await page.locator('input[type="email"]').waitFor({ timeout: 8000 });
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('form button[type="submit"]').click();
  await page.locator('input[name="code"]').waitFor({ timeout: 8000 });
  await page.locator('input[name="code"]').fill('123456');
  await page.locator('form button[type="submit"]').click();
  await page.waitForSelector('nav:not([hidden])', { timeout: 8000 });
  return { ctx, page };
}

async function shot(page, name, full = true) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(outDir, `${name}.png`), fullPage: full });
  console.log('  wrote', `${name}.png`);
}

const report = [];
async function measure(page, label) {
  const m = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const small = [...document.querySelectorAll('main button, main select, main label.check-row:not([hidden]), main a.ts-link')]
      .filter((e) => e.offsetParent !== null && e.closest('.ts'))
      .map((e) => ({ text: (e.textContent || '').trim().slice(0, 30), h: Math.round(e.getBoundingClientRect().height) }))
      .filter((e) => e.h < 48);
    return { vw, scrollWidth: document.documentElement.scrollWidth, small };
  });
  const line = `${label}: viewport ${m.vw}px, scrollWidth ${m.scrollWidth}px, controls under 48px: ${m.small.length ? JSON.stringify(m.small) : 'none'}`;
  report.push(line);
  console.log('  ' + line);
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  console.log('Serving', root, 'at', base);
  const browser = await chromium.launch({ headless: true });
  try {
    // The step itself, every device and theme. Reached through the Plan and billing page.
    for (const [device, theme] of [['iphone', 'light'], ['iphone', 'dusk'], ['android', 'light'], ['android', 'dusk'], ['mac', 'light'], ['mac', 'dusk'], ['narrow', 'light']]) {
      const { ctx, page } = await open(browser, base, device, theme, free);
      await page.locator('nav button').filter({ hasText: 'Plan and billing' }).first().click();
      await page.waitForTimeout(300);
      await shot(page, `step-${device}-${theme}`);
      if (theme === 'light') await measure(page, `step ${device}`);
      // The country picked in the EU: the waiver appears and the prices include tax.
      if (await page.locator('select[name=billing-country]').count()) {
        await page.locator('select[name=billing-country]').selectOption('DE');
        await page.waitForTimeout(300);
        await shot(page, `step-${device}-${theme}-eu`);
        if (theme === 'light') await measure(page, `step ${device} with a country and the waiver`);
      }
      await ctx.close();
    }
    // Only the new flow has these states.
    const { ctx, page } = await open(browser, base, 'iphone', 'light', free, { query: '?start=trial&interval=year' });
    await page.waitForTimeout(500);
    const deep = await page.locator('h1').first().textContent();
    console.log('  deep link title:', deep);
    await shot(page, 'state-deep-link-yearly-eu-iphone-light');
    if (await page.locator('[data-wallet=apple_pay]').count()) {
      // By keyboard and by its label: focus the labelled picker and type the country name.
      await page.getByLabel('Billing country').focus();
      await page.keyboard.type('Germany');
      await page.waitForTimeout(300);
      console.log('  picker by label, value after typing:', await page.getByLabel('Billing country').inputValue());
      await page.locator('input[name=age]').check();
      await page.locator('input[name=waiver]').check();
      await shot(page, 'state-confirmed-iphone-light');
      await page.locator('[data-wallet=apple_pay]').click();
      await page.waitForTimeout(400);
      await shot(page, 'state-started-iphone-light');
    }
    await ctx.close();

    const dec = await open(browser, base, 'android', 'light', free, { decline: true, query: '?start=trial' });
    if (await dec.page.locator('[data-action=card]').count()) {
      await dec.page.locator('select[name=billing-country]').selectOption('US');
      await dec.page.locator('input[name=age]').check();
      await dec.page.locator('[data-action=card]').click();
      await dec.page.locator('[data-card=visa-declines]').click();
      await dec.page.locator('[data-action=card-start]').click();
      await dec.page.waitForTimeout(400);
      await shot(dec.page, 'state-declined-android-light');
    }
    await dec.ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
  await writeFile(resolve(outDir, 'measurements.txt'), report.join('\n') + '\n');
  console.log('\nDone:', outDir);
}
main().catch((e) => { console.error(e); process.exit(1); });
