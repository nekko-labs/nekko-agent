/**
 * Headless visual evidence for /account pages.
 * Usage: node scripts/account-evidence.mjs
 * Writes screenshots to .shots/account-evidence/
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../apps/website/', import.meta.url));
const outDir = fileURLToPath(new URL('../.shots/account-evidence/', import.meta.url));

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function candidates(pathname) {
  if (pathname.endsWith('/')) return [`${pathname}index.html`];
  if (extname(pathname)) return [pathname];
  return [`${pathname}.html`, `${pathname}/index.html`, pathname];
}

function createWebsiteServer() {
  const inside = root.endsWith(sep) ? root : root + sep;
  return createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return;
    }
    for (const p of candidates(decodeURIComponent(new URL(req.url, 'http://x').pathname))) {
      const abs = resolve(root, '.' + p);
      if (!abs.startsWith(inside)) { res.writeHead(403).end(); return; }
      try {
        const buf = await readFile(abs);
        res.writeHead(200, { 'Content-Type': types[extname(abs)] || 'application/octet-stream' }).end(buf);
        return;
      } catch { /* try next candidate */ }
    }
    res.writeHead(404).end('Not found');
  });
}

// --- Mock API data (placeholder values only, no real prices or account data) ---
const MOCK_EMAIL = 'user@example.com';
const MOCK_PLAN_FREE = 'free';
const MOCK_PLAN_PRO = 'pro';

const mockFree = {
  mode: 'simulated', plan: MOCK_PLAN_FREE, status: 'none', interval: null,
  trialEndsAt: null, currentPeriodEnd: null, cancelAtPeriodEnd: false,
  paymentMethod: null, billingDetails: null, upcomingInvoice: null,
  earlyCardBonusAvailable: false, earlyCardBonusDays: 0,
  prices: { monthly: 100, yearly: 1000, currency: 'usd' },
  requiresWithdrawalWaiver: false,
};

const mockTrialing = {
  mode: 'simulated', plan: MOCK_PLAN_PRO, status: 'trialing', interval: null,
  trialEndsAt: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
  currentPeriodEnd: null, cancelAtPeriodEnd: false,
  paymentMethod: null, billingDetails: null,
  upcomingInvoice: { subtotalMinor: 100, taxMinor: 21, totalMinor: 121, currency: 'usd', date: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString() },
  earlyCardBonusAvailable: true, earlyCardBonusDays: 7,
  prices: { monthly: 100, yearly: 1000, currency: 'usd' },
  requiresWithdrawalWaiver: false,
};

const mockActive = {
  mode: 'simulated', plan: MOCK_PLAN_PRO, status: 'active', interval: 'month',
  trialEndsAt: null,
  currentPeriodEnd: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
  cancelAtPeriodEnd: false,
  paymentMethod: { brand: 'Visa', last4: '4242', expMonth: 12, expYear: 2029 },
  billingDetails: null,
  upcomingInvoice: { subtotalMinor: 100, taxMinor: 21, totalMinor: 121, currency: 'usd', date: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString() },
  earlyCardBonusAvailable: false, earlyCardBonusDays: 0,
  prices: { monthly: 100, yearly: 1000, currency: 'usd' },
  requiresWithdrawalWaiver: false,
};

const mockActiveCancels = { ...mockActive, cancelAtPeriodEnd: true };

const mockSessions = [
  { id: 'tok-1', label: 'Nekko Agent Desktop', purpose: 'desktop', createdAt: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(), lastUsedAt: new Date().toISOString(), isCurrent: true, hasSyncDevice: true },
  { id: 'tok-2', label: 'Nekko Agent iPhone', purpose: 'phone', createdAt: new Date(Date.now() - 5 * 24 * 3600 * 1000).toISOString(), lastUsedAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(), isCurrent: false, hasSyncDevice: false },
];

const mockInvoices = [
  { id: 'inv-1', number: 'NL-2026-000001', status: 'paid', totalMinor: 121, currency: 'usd', paidAt: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString(), createdAt: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString() },
  { id: 'inv-2', number: 'NL-2026-000002', status: 'paid', totalMinor: 121, currency: 'usd', paidAt: new Date(Date.now() - 60 * 24 * 3600 * 1000).toISOString(), createdAt: new Date(Date.now() - 60 * 24 * 3600 * 1000).toISOString() },
];

const mockProfile = { displayName: null, marketingConsent: false, productUpdatesConsent: true };

function buildFetchMock(billingData) {
  const billingJson = JSON.stringify(billingData);
  const sessionsJson = JSON.stringify(mockSessions);
  const invoicesJson = JSON.stringify(mockInvoices);
  const profileJson = JSON.stringify(mockProfile);
  const accountJson = JSON.stringify({ id: 'user-1', email: MOCK_EMAIL, plan: billingData.plan, canSync: true });
  return `
  (function() {
    var _fetch = window.fetch.bind(window);
    window.fetch = function(url, opts) {
      opts = opts || {};
      var u = typeof url === 'string' ? url : (url && url.url) || '';
      // OTP: respond ok
      if (u.includes('supabase.co/auth/v1/otp')) {
        return Promise.resolve(new Response('{}', {status:200, headers:{'content-type':'application/json'}}));
      }
      // Verify: return a fake access token
      if (u.includes('supabase.co/auth/v1/verify')) {
        return Promise.resolve(new Response(JSON.stringify({access_token:'mock-supabase-token'}), {status:200, headers:{'content-type':'application/json'}}));
      }
      // Session POST: return a valid session
      if (u.includes('/v1/auth/session') && opts.method === 'POST') {
        return Promise.resolve(new Response(JSON.stringify({token:'mock-token',account:${accountJson}}), {status:201, headers:{'content-type':'application/json'}}));
      }
      // Auth config
      if (u.includes('/v1/auth/config')) {
        return Promise.resolve(new Response(JSON.stringify({supabaseUrl:'https://mock.supabase.co',supabaseAnonKey:'mock-key',providers:[]}), {status:200, headers:{'content-type':'application/json'}}));
      }
      // Billing account
      if (u.includes('/v1/billing/account')) {
        return Promise.resolve(new Response(${JSON.stringify(billingJson)}, {status:200, headers:{'content-type':'application/json'}}));
      }
      // Sessions list
      if (u.includes('/v1/account/sessions') && (!opts.method || opts.method === 'GET')) {
        return Promise.resolve(new Response(${JSON.stringify(sessionsJson)}, {status:200, headers:{'content-type':'application/json'}}));
      }
      // Profile
      if (u.includes('/v1/account/profile') && (!opts.method || opts.method === 'GET')) {
        return Promise.resolve(new Response(${JSON.stringify(profileJson)}, {status:200, headers:{'content-type':'application/json'}}));
      }
      // Invoices list
      if (u.includes('/v1/billing/invoices') && !u.includes('/link') && !u.includes('/download') && (!opts.method || opts.method === 'GET')) {
        return Promise.resolve(new Response(${JSON.stringify(invoicesJson)}, {status:200, headers:{'content-type':'application/json'}}));
      }
      // Me
      if (u.includes('/v1/auth/me')) {
        return Promise.resolve(new Response(JSON.stringify({account:${accountJson}}), {status:200, headers:{'content-type':'application/json'}}));
      }
      return _fetch(url, opts);
    };
  })();`;
}

async function screenshot(page, name) {
  const path = resolve(outDir, name + '.png');
  await page.screenshot({ path, fullPage: false });
  console.log('  wrote', name + '.png');
}

function sectionTitle(key) {
  const titles = { overview: 'Overview', plan: 'Plan and billing', invoices: 'Invoices', details: 'Billing details', data: 'Data and consent', close: 'Close account' };
  return titles[key] || key;
}

async function captureSignedIn(browser, base, label, billingData, section) {
  const viewports = [
    { name: 'desktop', width: 1280, height: 800 },
    { name: 'mobile', width: 390, height: 844 },
  ];
  const themes = ['light', 'dusk'];

  for (const vp of viewports) {
    for (const theme of themes) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        colorScheme: theme === 'dusk' ? 'dark' : 'light',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      });
      const page = await ctx.newPage();

      // Inject dusk theme attribute before page script runs (separate from fetch mock
      // to avoid any syntax-concatenation edge case)
      if (theme === 'dusk') {
        await page.addInitScript(`document.documentElement.setAttribute('data-ds-theme','dusk')`);
      }
      // Inject fetch mock
      await page.addInitScript(buildFetchMock(billingData));

      await page.goto(base + '/account');
      await page.waitForLoadState('networkidle');

      // Complete the sign-in flow through the mock
      try {
        const emailInput = page.locator('input[type="email"]');
        await emailInput.waitFor({ timeout: 4000 });
        await emailInput.fill('user@example.com');
        await page.locator('form button[type="submit"]').click();
        await page.locator('input[name="code"]').waitFor({ timeout: 4000 });
        await page.locator('input[name="code"]').fill('123456');
        await page.locator('form button[type="submit"]').click();
        await page.waitForSelector('nav:not([hidden])', { timeout: 5000 });
        // Re-apply dusk attribute after sign-in in case any DOM rebuild removed it
        if (theme === 'dusk') {
          await page.evaluate(() => document.documentElement.setAttribute('data-ds-theme', 'dusk'));
        }
      } catch (e) {
        console.warn('  sign-in flow incomplete for', label, vp.name, theme, ':', e.message.slice(0, 80));
      }

      // Navigate to target section
      if (section && section !== 'overview') {
        try {
          const navBtn = page.locator('nav button').filter({ hasText: sectionTitle(section) }).first();
          await navBtn.click({ timeout: 2000 });
          await page.waitForLoadState('networkidle');
        } catch {}
      }

      await page.waitForTimeout(300);
      const name = `${label}-${vp.name}-${theme}`;
      await screenshot(page, name);
      await ctx.close();
    }
  }
}

async function run() {
  await mkdir(outDir, { recursive: true });

  const server = createWebsiteServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  console.log(`Serving website at ${base}`);

  const browser = await chromium.launch({ headless: true });

  // 1. Sign-in screen (not signed in)
  console.log('\n1. Sign-in screen');
  for (const [vpName, vpW, vpH] of [['desktop', 1280, 800], ['mobile', 390, 844]]) {
    for (const [themeName, cs] of [['light', 'light'], ['dusk', 'dark']]) {
      const ctx = await browser.newContext({ viewport: { width: vpW, height: vpH }, colorScheme: cs });
      const page = await ctx.newPage();
      if (themeName === 'dusk') {
        await page.addInitScript(`document.documentElement.setAttribute('data-ds-theme','dusk')`);
      }
      await page.addInitScript(`
        (function() {
          var _fetch = window.fetch.bind(window);
          window.fetch = function(url, opts) {
            var u = typeof url === 'string' ? url : '';
            if (u.includes('/v1/auth/config')) return Promise.resolve(new Response(JSON.stringify({supabaseUrl:'https://mock.supabase.co',supabaseAnonKey:'mock-key',providers:[]}),{status:200,headers:{'content-type':'application/json'}}));
            return _fetch(url, opts);
          };
        })();
      `);
      await page.goto(base + '/account');
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(300);
      await screenshot(page, `01-signin-${vpName}-${themeName}`);
      await ctx.close();
    }
  }

  // 2. Overview - Pro active
  console.log('\n2. Overview (active Pro)');
  await captureSignedIn(browser, base, '02-overview-active', mockActive, 'overview');

  // 3. Overview - Free
  console.log('\n3. Overview (free)');
  await captureSignedIn(browser, base, '03-overview-free', mockFree, 'overview');

  // 4. Plan - trialing (no card)
  console.log('\n4. Plan - trialing no card');
  await captureSignedIn(browser, base, '04-plan-trialing', mockTrialing, 'plan');

  // 5. Plan - active monthly
  console.log('\n5. Plan - active monthly');
  await captureSignedIn(browser, base, '05-plan-active', mockActive, 'plan');

  // 6. Plan - active, cancels at period end
  console.log('\n6. Plan - cancels at period end');
  await captureSignedIn(browser, base, '06-plan-cancels', mockActiveCancels, 'plan');

  // 7. Invoices
  console.log('\n7. Invoices');
  await captureSignedIn(browser, base, '07-invoices', mockActive, 'invoices');

  // 8. Billing details
  console.log('\n8. Billing details');
  await captureSignedIn(browser, base, '08-billing-details', mockActive, 'details');

  // 9. Data and consent
  console.log('\n9. Data and consent');
  await captureSignedIn(browser, base, '09-data-consent', mockActive, 'data');

  // 10. Close account
  console.log('\n10. Close account');
  await captureSignedIn(browser, base, '10-close-account', mockActive, 'close');

  await browser.close();
  server.close();

  console.log('\nDone. Screenshots in .shots/account-evidence/');
}

run().catch(e => { console.error(e); process.exit(1); });
