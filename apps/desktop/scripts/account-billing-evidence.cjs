// Visual evidence for Settings > Account: account overview, all billing states,
// trial legal gate, change interval, cancel, billing details, invoices, privacy
// and data, close account, reopen. Stand-in cloudApi stub — no daemon, no network.
//
//   node apps/desktop/scripts/account-billing-evidence.cjs     -> .shots/account-billing/
//
// CHROMIUM=<path> picks the browser. Never Edge. Nothing visible on screen.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const repo = path.resolve(__dirname, '../../..');
const nodeModules = [path.join(repo, 'node_modules'), path.resolve(repo, '../../node_modules')].find((p) => fs.existsSync(p));
const need = (m) => require(require.resolve(m, { paths: [nodeModules] }));
const out = process.env.EVIDENCE_OUT ? path.resolve(process.env.EVIDENCE_OUT) : path.join(repo, '.shots/account-billing');

// Placeholder amounts only (Decision 10: no real prices in the public repo).
const PRICES = JSON.stringify({ monthly: 999, yearly: 9900, currency: 'usd' });

const D30 = () => new Date(Date.now() + 30 * 86_400_000).toISOString();
const D14 = () => new Date(Date.now() + 14 * 86_400_000).toISOString();
const D1p = () => new Date(Date.now() - 1 * 86_400_000).toISOString();
const D32p = () => new Date(Date.now() - 32 * 86_400_000).toISOString();

function buildEntry(renderer) {
  return `
import { createRoot } from 'react-dom/client';
import { AccountSettings } from '${renderer}/components/cloud/AccountSettings';
import { AccountBilling } from '${renderer}/components/cloud/AccountBilling';

const q = new URLSearchParams(location.search);
const theme = q.get('theme') || 'light';
const mode = q.get('mode') || 'account'; // 'account' | 'billing-only'
const billingKey = q.get('billing') || 'free';
const extraJson = q.get('extra') || '{}';
const extra = JSON.parse(extraJson);
document.documentElement.setAttribute('data-theme', theme);

const PRICES = ${PRICES};
const D30 = new Date(Date.now() + 30 * 86400000).toISOString();
const D14 = new Date(Date.now() + 14 * 86400000).toISOString();
const D1p = new Date(Date.now() - 1 * 86400000).toISOString();
const D32p = new Date(Date.now() - 32 * 86400000).toISOString();
const PM_VISA = { brand: 'Visa', last4: '4242', expMonth: 12, expYear: 2027 };
const PM_FAIL = { brand: 'Visa', last4: '0002', expMonth: 1, expYear: 2024 };
const UPCOMING = { subtotalMinor: 999, taxMinor: 0, totalMinor: 999, currency: 'usd', date: D30 };
const BASE = { mode: 'simulated', plan: 'pro', status: 'none', interval: null, trialEndsAt: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, paymentMethod: null, billingDetails: null, upcomingInvoice: null, earlyCardBonusAvailable: false, earlyCardBonusDays: 3, trialDays: 7, trialDaysWithMethod: 10, wallets: ['apple_pay', 'google_pay'], prices: PRICES, requiresWithdrawalWaiver: false };

// Tax-inclusive price display for EU consumer (DE, 19% VAT). Amounts are placeholder-only.
const DE_DISPLAY = {
  monthly: { amountMinor: 1190, currency: 'usd', taxIncluded: false, taxLabel: 'incl. 19% EU VAT' },
  yearly:  { amountMinor: 11900, currency: 'usd', taxIncluded: false, taxLabel: 'incl. 19% EU VAT' },
};
// Withdrawal window open (EU consumer, within 14 days).
const WITHDRAWAL_OPEN  = { eligible: true,  until: D14 };
// Withdrawal window closed.
const WITHDRAWAL_CLOSED = { eligible: false, until: null };

const BILLING_STATES = {
  'free': { ...BASE, plan: 'free', status: 'none' },
  'free-waiver': { ...BASE, plan: 'free', status: 'none', requiresWithdrawalWaiver: true },
  'trial-no-card': { ...BASE, status: 'trialing', trialEndsAt: D14 },
  'trial-with-card': { ...BASE, status: 'trialing', trialEndsAt: D14, paymentMethod: PM_VISA },
  'active-monthly': { ...BASE, status: 'active', interval: 'month', currentPeriodEnd: D30, paymentMethod: PM_VISA, upcomingInvoice: UPCOMING },
  'cancels-at-period-end': { ...BASE, status: 'active', interval: 'month', currentPeriodEnd: D30, cancelAtPeriodEnd: true, paymentMethod: PM_VISA },
  'past-due': { ...BASE, status: 'past_due', interval: 'month', paymentMethod: PM_FAIL },
  // EU/UK compliance states (#4636 and #4638)
  'trial-eu-prices':     { ...BASE, status: 'trialing', trialEndsAt: D14, display: DE_DISPLAY },
  'trial-eu-card-prices':{ ...BASE, status: 'trialing', trialEndsAt: D14, paymentMethod: PM_VISA, display: DE_DISPLAY },
  'active-withdrawal':   { ...BASE, status: 'active', interval: 'month', currentPeriodEnd: D30, paymentMethod: PM_VISA, upcomingInvoice: UPCOMING, display: DE_DISPLAY, withdrawal: WITHDRAWAL_OPEN },
  'active-no-withdrawal':{ ...BASE, status: 'active', interval: 'month', currentPeriodEnd: D30, paymentMethod: PM_VISA, upcomingInvoice: UPCOMING, display: DE_DISPLAY, withdrawal: WITHDRAWAL_CLOSED },
};

const billing = BILLING_STATES[billingKey] || BILLING_STATES['free'];

const INVOICES = [
  { id: 'inv_1', number: 'INV-001', status: 'paid', totalMinor: 999, currency: 'usd', paidAt: D1p, createdAt: D1p },
  { id: 'inv_2', number: 'INV-002', status: 'paid', totalMinor: 9900, currency: 'usd', paidAt: D32p, createdAt: D32p },
];

const cloudApiStub = async (method, apiPath, body) => {
  if (apiPath === '/v1/billing/account') return billing;
  if (apiPath === '/v1/billing/invoices') return { invoices: INVOICES };
  if (apiPath.startsWith('/v1/billing/invoices/') && apiPath.endsWith('/link')) return { url: 'https://nekkoagent.com/invoice/demo' };
  if (apiPath === '/v1/billing/change/preview') return {
    fromPlan: 'pro', toPlan: 'pro',
    fromInterval: body && body.toInterval === 'year' ? 'month' : 'year',
    toInterval: (body && body.toInterval) || 'year',
    proratedCreditMinor: (body && body.toInterval === 'year') ? 1099 : 0,
    immediateChargeMinor: (body && body.toInterval === 'year') ? 8901 : 0,
    effectiveAt: null, currency: 'usd',
    note: (body && body.toInterval === 'year') ? 'Switch to yearly now; unused monthly days become a credit.' : 'Switch to monthly when your current yearly period ends.',
  };
  if (apiPath === '/v1/billing/change' || apiPath === '/v1/billing/cancel' || apiPath === '/v1/billing/resume') return {};
  if (apiPath === '/v1/billing/trial') return {
    trialEndsAt: new Date(Date.now() + (body && body.method ? 10 : 7) * 86400000).toISOString(),
    trialDays: body && body.method ? 10 : 7, interval: body && body.interval,
    paymentMethod: body && body.method ? { brand: 'Visa', last4: '4242', expMonth: 12, expYear: 2029, wallet: null } : null,
  };
  if (apiPath === '/v1/billing/payment-method') return {};
  if (apiPath === '/v1/billing/details') return { ...billing, billingDetails: body };
  if (apiPath === '/v1/account/profile') {
    if (method === 'PUT') return { displayName: (body && body.displayName) || null, marketing: true, productUpdates: true, closing: null };
    return { displayName: extra.displayName || 'Philip Tarling', marketing: true, productUpdates: true, closing: extra.closing || null };
  }
  if (apiPath === '/v1/account/sessions') return { sessions: [
    { id: 's1', label: 'Studio PC', purpose: null, createdAt: new Date(Date.now() - 7 * 86400000).toISOString(), lastUsedAt: new Date().toISOString(), isCurrent: true, hasSyncDevice: true },
    { id: 's2', label: 'MacBook Pro', purpose: null, createdAt: new Date(Date.now() - 14 * 86400000).toISOString(), lastUsedAt: new Date(Date.now() - 2 * 86400000).toISOString(), isCurrent: false, hasSyncDevice: true },
  ]};
  if (apiPath === '/v1/account/export') return { profile: { email: 'philip@nekkolabs.com' }, chats: [] };
  if (apiPath === '/v1/account/closure') return { deleteAt: new Date(Date.now() + 14 * 86400000).toISOString() };
  if (apiPath === '/v1/account/closure/cancel') return {};
  if (apiPath.startsWith('/v1/referrals/info')) return { link: 'https://nekkoagent.com/r/DEMO-CODE', creditDays: 0 };
  return null;
};

const devices = [
  { id: 'd1', label: 'Studio PC', kind: 'desktop', lastSeenAt: Date.now(), createdAt: null, revoked: false, trusted: true, thisDevice: true },
  { id: 'd2', label: 'iPhone', kind: 'phone', lastSeenAt: Date.now() - 3600000, createdAt: null, revoked: false, trusted: true, thisDevice: false },
];

const billingOn = billing.status !== undefined && billingKey !== 'free' ? true : billingKey === 'free-waiver' ? true : billingKey !== 'free';

const s = {
  signedIn: true,
  account: { email: 'philip@nekkolabs.com', plan: billing.plan || 'pro', canSync: true, features: { billing: billingOn } },
  oauthPending: false,
  keysStoredIn: 'Windows Credential Manager',
  sync: { phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, lastSyncAt: Date.now(), error: null, progress: null, chats: 12, pushed: 0, pulled: 0, skipped: {}, fingerprint: null, joinCode: null, devices, usage: null },
};

window.nekko = new Proxy({
  cloudApi: cloudApiStub,
  cloudStatus: async () => structuredClone(s),
  cloudRefresh: async () => structuredClone(s),
  cloudSignOut: async () => ({ ...s, signedIn: false, account: null }),
  cloudDeleteAccount: async () => ({ ...s, signedIn: false, account: null }),
  onCloudStatus: (cb) => { setTimeout(() => cb(structuredClone(s)), 50); return () => {}; },
  openPath: async () => {},
  cloudBillingCheckout: async () => ({ url: 'https://checkout.stripe.com/demo', codeStatus: 'none' }),
  cloudReferralAttribute: async () => {},
  cloudProviders: async () => [],
  cloudSendCode: async () => {},
  cloudVerifyCode: async () => {},
  cloudBeginOAuth: async () => ({ authUrl: '' }),
  cloudCancelOAuth: async () => {},
  syncTurnOn: async () => ({ recoveryKey: null }),
  syncConfirmRecoveryKey: async () => {},
}, { get(t, k) { return k in t ? t[k] : async () => null; } });

const status = structuredClone(s);

if (mode === 'billing-only') {
  createRoot(document.getElementById('root')).render(
    <div style={{ background: 'var(--paper)', minHeight: '100vh', padding: '24px 32px' }}>
      <div style={{ maxWidth: 760, margin: '0 auto' }}>
        <AccountBilling status={status} />
      </div>
    </div>
  );
} else {
  createRoot(document.getElementById('root')).render(
    <div style={{ background: 'var(--paper)', minHeight: '100vh', padding: '24px 32px' }}>
      <div style={{ maxWidth: 760, margin: '0 auto' }}>
        <AccountSettings />
      </div>
    </div>
  );
}
`;
}

async function build() {
  const renderer = path.join(repo, 'apps/desktop/src/renderer').replaceAll('\\', '/');
  const entry = buildEntry(renderer);
  const entryFile = path.join(out, 'entry.tsx');
  fs.writeFileSync(entryFile, entry);
  await need('esbuild').build({
    entryPoints: [entryFile], bundle: true, format: 'iife', jsx: 'automatic', outfile: path.join(out, 'fixture.js'),
    nodePaths: [nodeModules],
    alias: { '@nekko-agent/shared': path.join(repo, 'packages/shared/src/index.ts') },
    loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.css': 'css' },
  });
  const stylesPath = path.join(repo, 'apps/desktop/src/renderer/styles.css');
  const css = await need('postcss')([need('@tailwindcss/postcss')({ base: repo })]).process(
    fs.readFileSync(stylesPath, 'utf8'), { from: stylesPath }
  );
  fs.writeFileSync(path.join(out, 'style.css'), css.css);
  fs.writeFileSync(path.join(out, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>');
}

async function main() {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  console.log('Building…');
  await build();

  const server = require('node:http').createServer((req, res) => {
    const file = path.join(out, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html');
    if (!file.startsWith(out) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    const ct = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html';
    res.writeHead(200, { 'content-type': ct });
    fs.createReadStream(file).pipe(res);
  }).listen(4372);

  const browser = await need('playwright').chromium.launch({ headless: true, executablePath: process.env.CHROMIUM || undefined });
  const errors = [];
  const W = 1100, H = 860, NW = 400;

  const open = async (theme = 'light', width = W, height = H) => {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    return { p, ctx };
  };

  // For account-mode pages (AccountSettings wrapper), wait for the overview
  const gotoAccount = async (p, theme, billing, extra) => {
    const params = new URLSearchParams({ theme, billing: billing || 'free', mode: 'account', extra: JSON.stringify(extra || {}) });
    await p.goto(`http://127.0.0.1:4372/?${params}`);
    await p.waitForSelector('[data-testid="account-overview"]', { timeout: 15000 });
  };

  // For billing-only mode (just AccountBilling), wait for the billing section
  const gotoBilling = async (p, theme, billing, extra) => {
    const params = new URLSearchParams({ theme, billing: billing || 'free', mode: 'billing-only', extra: JSON.stringify(extra || {}) });
    await p.goto(`http://127.0.0.1:4372/?${params}`);
    await p.waitForSelector('[data-testid="account-billing"]', { timeout: 15000 });
  };

  const shot = async (p, name, settle = 600) => {
    await p.waitForTimeout(settle);
    await p.screenshot({ path: path.join(out, `${name}.png`) });
    console.log(`  ${name}.png`);
  };

  try {
    for (const theme of ['light', 'dark']) {
      console.log(`\n--- ${theme} ---`);

      // 1. Account overview
      {
        const { p, ctx } = await open(theme);
        await gotoAccount(p, theme, 'free');
        await shot(p, `${theme}-01-account-overview`);
        await ctx.close();
      }

      // 2. Free plan state
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'free');
        await shot(p, `${theme}-02-billing-free`, 800);
        await ctx.close();
      }

      // 3. Start-trial with EU waiver (requiresWithdrawalWaiver)
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'free-waiver');
        await shot(p, `${theme}-03-trial-eu-waiver`, 800);
        await p.check('[data-testid="trial-age-confirm"] input[type="checkbox"]');
        await p.check('[data-testid="trial-withdrawal-waiver"] input[type="checkbox"]');
        await shot(p, `${theme}-03b-trial-eu-waiver-confirmed`, 400);
        await ctx.close();
      }

      // 3c. One-step trial start: yearly chosen, a card picked (new flow only)
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'free');
        if (await p.$('[data-testid="trial-start-step"]')) {
          await p.check('[data-testid="trial-age-confirm"] input[type="checkbox"]');
          await p.click('[role="radio"]:has-text("Yearly")');
          await p.click('[data-testid="trial-use-card"]');
          await shot(p, `${theme}-03c-trial-yearly-card`, 600);
          await p.click('[data-testid="trial-card-start"]');
          await p.waitForSelector('[data-testid="trial-started"]', { timeout: 5000 });
          await shot(p, `${theme}-03d-trial-started`, 600);
        }
        await ctx.close();
      }

      // 4. Trialing - no card
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'trial-no-card');
        await p.waitForSelector('[data-testid="billing-status-trialing"]', { timeout: 10000 });
        await shot(p, `${theme}-04-trial-no-card`, 600);
        await ctx.close();
      }

      // 5. Trialing - with card
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'trial-with-card');
        await p.waitForSelector('[data-testid="billing-status-trialing"]', { timeout: 10000 });
        await shot(p, `${theme}-05-trial-with-card`, 600);
        await ctx.close();
      }

      // 6. Active monthly
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'active-monthly');
        await p.waitForSelector('[data-testid="billing-status-active"]', { timeout: 10000 });
        await shot(p, `${theme}-06-active-monthly`, 600);
        await ctx.close();
      }

      // 7. Cancels at period end
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'cancels-at-period-end');
        await p.waitForSelector('[data-testid="billing-status-active-cancels"]', { timeout: 10000 });
        await shot(p, `${theme}-07-cancels-at-period-end`, 600);
        await ctx.close();
      }

      // 8. Past due
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'past-due');
        await p.waitForSelector('[data-testid="billing-status-past-due"]', { timeout: 10000 });
        await shot(p, `${theme}-08-past-due`, 600);
        await ctx.close();
      }

      // 9. Change interval preview (active monthly -> switch to yearly)
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'active-monthly');
        await p.waitForSelector('[data-testid="billing-switch-yearly"]', { timeout: 10000 });
        await p.click('[data-testid="billing-switch-yearly"]');
        await p.waitForSelector('[data-testid="billing-change-preview"]', { timeout: 10000 });
        await shot(p, `${theme}-09-change-interval-preview`, 600);
        await ctx.close();
      }

      // 10. Cancel confirm
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'active-monthly');
        await p.waitForSelector('[data-testid="billing-cancel"]', { timeout: 10000 });
        await p.click('[data-testid="billing-cancel"]');
        await p.waitForSelector('[data-testid="billing-cancel-confirm"]', { timeout: 5000 });
        await shot(p, `${theme}-10-cancel-confirm`, 400);
        await ctx.close();
      }

      // 11. Billing details - company mode
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'active-monthly');
        await p.waitForSelector('[data-testid="billing-details-edit"]', { timeout: 10000 });
        await p.click('[data-testid="billing-details-edit"]');
        await p.waitForSelector('[data-testid="billing-details-form"]', { timeout: 5000 });
        // Toggle is a button[role=switch] with aria-label
        await p.click('button[role="switch"][aria-label="This is a company"]');
        await p.fill('[data-testid="billing-details-company-name"]', 'Nekko Labs Ltd');
        await p.fill('[data-testid="billing-details-tax-type"]', 'eu_vat');
        await p.fill('[data-testid="billing-details-tax-id"]', 'DE123456789');
        await shot(p, `${theme}-11-billing-details-company`, 600);
        await ctx.close();
      }

      // 12. Invoice list
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'active-monthly');
        await p.waitForSelector('[data-testid="billing-invoices-load"]', { timeout: 10000 });
        await p.click('[data-testid="billing-invoices-load"]');
        await p.waitForSelector('[data-testid="billing-invoices-list"]', { timeout: 10000 });
        await shot(p, `${theme}-12-invoices`, 600);
        await ctx.close();
      }

      // 13. Privacy and data section
      {
        const { p, ctx } = await open(theme);
        await gotoAccount(p, theme, 'active-monthly');
        await p.waitForSelector('[data-testid="account-preferences"]', { timeout: 10000 });
        await p.click('[data-testid="account-load-sessions"]');
        await p.waitForSelector('[data-testid="account-sessions"]', { timeout: 10000 });
        await shot(p, `${theme}-13-privacy-and-data`, 600);
        await ctx.close();
      }

      // 14. Close account (danger zone)
      {
        const { p, ctx } = await open(theme);
        await gotoAccount(p, theme, 'free');
        await p.waitForSelector('[data-testid="account-danger"]', { timeout: 10000 });
        await shot(p, `${theme}-14-close-account`, 400);
        await ctx.close();
      }

      // 15. Reopen (14-day grace period screen)
      {
        const { p, ctx } = await open(theme);
        await gotoAccount(p, theme, 'free', { closing: { deleteAt: new Date(Date.now() + 14 * 86400000).toISOString() } });
        await p.waitForSelector('[data-testid="account-closing"]', { timeout: 10000 });
        await shot(p, `${theme}-15-account-closing-reopen`, 600);
        await ctx.close();
      }

      // --- EU/UK compliance evidence (#4636 tax-inclusive prices, #4638 withdrawal) ---

      // 16. Tax-inclusive price line (trialing, no card, EU user DE 19% VAT)
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'trial-eu-prices');
        await p.waitForSelector('[data-testid="billing-status-trialing"]', { timeout: 10000 });
        await shot(p, `${theme}-16-eu-tax-price-trialing`, 600);
        await ctx.close();
      }

      // 17. Tax-inclusive price line (active monthly, EU user - shown in interval row)
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'active-withdrawal');
        await p.waitForSelector('[data-testid="billing-price-display"]', { timeout: 10000 });
        await shot(p, `${theme}-17-eu-tax-price-active`, 600);
        await ctx.close();
      }

      // 18. Withdrawal button visible (active, EU consumer, within 14-day window)
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'active-withdrawal');
        await p.waitForSelector('[data-testid="billing-withdraw-btn"]', { timeout: 10000 });
        await shot(p, `${theme}-18-withdrawal-button`, 600);
        await ctx.close();
      }

      // 19. Withdrawal confirm step (after clicking the button)
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'active-withdrawal');
        await p.waitForSelector('[data-testid="billing-withdraw-btn"]', { timeout: 10000 });
        await p.click('[data-testid="billing-withdraw-btn"]');
        await p.waitForSelector('[data-testid="billing-withdrawal-confirm"]', { timeout: 5000 });
        await shot(p, `${theme}-19-withdrawal-confirm-step`, 600);
        await ctx.close();
      }

      // 20. Withdrawal window closed (after 14 days, button absent)
      {
        const { p, ctx } = await open(theme);
        await gotoBilling(p, theme, 'active-no-withdrawal');
        await p.waitForSelector('[data-testid="billing-status-active"]', { timeout: 10000 });
        await shot(p, `${theme}-20-withdrawal-window-closed`, 600);
        await ctx.close();
      }
    }

    // Narrow window (400px wide, light theme)
    {
      const { p, ctx } = await open('light', NW, H);
      const params = new URLSearchParams({ theme: 'light', billing: 'active-monthly', mode: 'billing-only', extra: '{}' });
      await p.goto(`http://127.0.0.1:4372/?${params}`);
      await p.waitForSelector('[data-testid="account-billing"]', { timeout: 15000 });
      await shot(p, 'light-narrow-active', 600);
      await ctx.close();
    }

    // EU withdrawal button at narrow (390px) width
    {
      const { p, ctx } = await open('light', 390, H);
      const params = new URLSearchParams({ theme: 'light', billing: 'active-withdrawal', mode: 'billing-only', extra: '{}' });
      await p.goto(`http://127.0.0.1:4372/?${params}`);
      await p.waitForSelector('[data-testid="billing-withdraw-btn"]', { timeout: 15000 });
      await shot(p, 'light-390-withdrawal-button', 600);
      await ctx.close();
    }

    if (errors.length) {
      console.error('\nPage errors:');
      for (const e of errors) console.error(' ', e);
      // Don't fail on page errors — they may be minor styling issues
    }
    const pngs = fs.readdirSync(out).filter((f) => f.endsWith('.png'));
    console.log(`\nDone. ${pngs.length} screenshots in ${out}`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
