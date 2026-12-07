/**
 * Headless visual evidence for /admin (Nekko Team dashboard).
 * Usage: node scripts/admin-evidence.mjs
 * Writes screenshots to .shots/admin-evidence/
 *
 * Uses Playwright Chromium (headless). No visible windows, no focus steal.
 * API calls are intercepted with mock data (example.com names only).
 * No real credentials, no real prices.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, rm } from 'node:fs/promises';

const root = fileURLToPath(new URL('../apps/website/', import.meta.url));
const outDir = fileURLToPath(new URL('../.shots/admin-evidence/', import.meta.url));

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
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
      } catch { /* try next */ }
    }
    res.writeHead(404).end('Not found');
  });
}

// ---------------------------------------------------------------------------
// Mock data (example.com only, no real data, no prices)
// ---------------------------------------------------------------------------
const MOCK_OVERVIEW = {
  waitlistSignups: { today: 3, days7: 24, days30: 87 },
  accountsCreated: { today: 1, days7: 6, days30: 22 },
  feedbackOpen: 7,
  privacyCasesOpen: 1,
  trends: {
    waitlistSignups: { days7: 'up', days30: 'up' },
    accountsCreated: { days7: 'flat', days30: 'up' },
  },
};

const MOCK_SIGNUPS = {
  rows: [
    { id: 'a1', email: 'alice@example.com', list: 'beta', status: 'confirmed', source: '/', marketing_opt_in: true, early_access: false, confirmed_at: '2026-12-01T10:00:00Z', invited_at: null, created_at: '2026-12-01T09:55:00Z' },
    { id: 'b2', email: 'bob@example.com', list: 'beta', status: 'invited', source: '/beta', marketing_opt_in: false, early_access: true, confirmed_at: '2026-11-28T14:00:00Z', invited_at: '2026-11-30T09:00:00Z', created_at: '2026-11-28T13:55:00Z' },
    { id: 'c3', email: 'carol@example.com', list: 'beta', status: 'joined', source: '/', marketing_opt_in: true, early_access: false, confirmed_at: '2026-11-20T10:00:00Z', invited_at: '2026-11-21T09:00:00Z', created_at: '2026-11-20T09:55:00Z' },
    { id: 'd4', email: 'dan@example.com', list: 'beta', status: 'pending', source: '/pricing', marketing_opt_in: false, early_access: false, confirmed_at: null, invited_at: null, created_at: '2026-12-05T11:00:00Z' },
    { id: 'e5', email: 'eve@example.com', list: 'beta', status: 'confirmed', source: '/beta', marketing_opt_in: true, early_access: true, confirmed_at: '2026-12-06T08:00:00Z', invited_at: null, created_at: '2026-12-06T07:55:00Z' },
  ],
  nextCursor: null,
  total: 87,
};

const MOCK_USERS = {
  rows: [
    { id: 'u1', email: 'alice@example.com', plan: 'pro', created_at: '2026-11-01T10:00:00Z', last_seen_at: '2026-12-06T14:22:00Z', devices_count: 2, country: 'JP' },
    { id: 'u2', email: 'bob@example.com', plan: 'free', created_at: '2026-11-15T09:00:00Z', last_seen_at: '2026-12-05T10:11:00Z', devices_count: 1 },
    { id: 'u3', email: 'carol@example.com', plan: 'trial', created_at: '2026-12-01T12:00:00Z', last_seen_at: '2026-12-07T08:00:00Z', devices_count: 3, country: 'US' },
  ],
  nextCursor: null,
  total: 22,
};

const MOCK_FEEDBACK = {
  rows: [
    { id: 'f1', received_at: '2026-12-07T09:00:00Z', app: 'desktop', status: 'new', assignee_email: null, message: 'The search is really slow when I have many files indexed. It takes about 3-4 seconds to show results.' },
    { id: 'f2', received_at: '2026-12-06T15:30:00Z', app: 'ios', status: 'triaged', assignee_email: 'staff@example.com', message: 'Love the new interface! One thing: the notification badge does not clear after I read messages.' },
    { id: 'f3', received_at: '2026-12-05T12:00:00Z', app: 'web', status: 'replied', assignee_email: 'staff@example.com', message: 'Please add dark mode support for the web interface.' },
    { id: 'f4', received_at: '2026-12-04T10:00:00Z', app: 'android', status: 'closed', assignee_email: null, message: 'App crashed when I tried to open a large PDF file.' },
  ],
  nextCursor: null,
  total: 7,
};

const MOCK_NOTIFICATIONS_PREFS = {
  events: {
    waitlist_signup: true,
    account_created: true,
    feedback_received: true,
    privacy_case_filed: true,
    newsletter_finished: false,
  },
  email_digest: true,
};

const MOCK_PUSH_SUBSCRIPTIONS = {
  subscriptions: [
    { id: 'sub1', device_name: 'MacBook Pro (Chrome)', created_at: '2026-11-30T10:00:00Z' },
    { id: 'sub2', device_name: 'iPhone 15 Pro (Safari PWA)', created_at: '2026-12-01T14:00:00Z' },
  ],
};

const MOCK_NEWSLETTERS = {
  rows: [
    { id: 'nl1', subject: 'Nekko Agent 1.5 is here', status: 'sent', total_count: 342, sent_count: 338, failed_count: 4, created_at: '2026-12-01T09:00:00Z' },
    { id: 'nl2', subject: 'Beta waitlist update - December 2026', status: 'draft', total_count: null, sent_count: 0, failed_count: 0, created_at: '2026-12-06T10:00:00Z' },
  ],
  nextCursor: null,
  total: 2,
};

const MOCK_AUDIT = {
  rows: [
    { id: 101, actor_email: 'philip@example.com', action: 'view_user', target_kind: 'user', target_id: 'u1', detail: {}, created_at: '2026-12-07T10:00:00Z' },
    { id: 100, actor_email: 'philip@example.com', action: 'export_signups', target_kind: null, target_id: null, detail: { rows: 42 }, created_at: '2026-12-07T09:30:00Z' },
    { id: 99, actor_email: 'travis@example.com', action: 'reply_feedback', target_kind: 'feedback', target_id: 'f3', detail: {}, created_at: '2026-12-06T15:00:00Z' },
    { id: 98, actor_email: 'philip@example.com', action: 'send_invite', target_kind: null, target_id: null, detail: { count: 5 }, created_at: '2026-12-05T11:00:00Z' },
  ],
  nextCursor: null,
};

const MOCK_STAFF = {
  rows: [
    { id: 's1', email: 'philip@example.com', role: 'admin', created_at: '2026-10-01T00:00:00Z' },
    { id: 's2', email: 'travis@example.com', role: 'staff', created_at: '2026-10-15T00:00:00Z' },
    { id: 's3', email: 'davide@example.com', role: 'staff', created_at: '2026-11-01T00:00:00Z' },
  ],
};

const MOCK_OUTREACH = {
  rows: [
    { id: 'o1', name: 'Alex Chen', email: 'alex@example.com', type: 'creator', status: 'active', last_contact_at: '2026-12-01T10:00:00Z', next_step: 'Send demo invite' },
    { id: 'o2', name: 'Jamie Press', email: 'jamie@example.com', type: 'press', status: 'active', last_contact_at: '2026-11-25T14:00:00Z', next_step: 'Follow up on review' },
    { id: 'o3', name: 'Sam Partner', email: 'sam@example.com', type: 'partner', status: 'paused', last_contact_at: '2026-11-10T10:00:00Z', next_step: null },
  ],
};

function buildMockFetch() {
  return `
  (function() {
    var _fetch = window.fetch.bind(window);
    var MOCK_ACCOUNT = ${JSON.stringify({ id: 's1', email: 'philip@example.com', plan: 'pro' })};
    var MOCK_SESSION = ${JSON.stringify({ token: 'nk_mock_token_for_evidence', account: { id: 's1', email: 'philip@example.com', plan: 'pro' } })};
    var responses = {
      'supabase.co/auth/v1/otp': { status: 200, body: '{}' },
      'supabase.co/auth/v1/verify': { status: 200, body: JSON.stringify({ access_token: 'mock-access-token' }) },
      '/v1/auth/config': { status: 200, body: JSON.stringify({ supabaseUrl: 'https://mock.supabase.co', supabaseAnonKey: 'mock-key', providers: [] }) },
      '/v1/auth/session': { status: 201, body: JSON.stringify(MOCK_SESSION) },
      '/v1/staff/overview': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_OVERVIEW))} },
      '/v1/staff/signups': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_SIGNUPS))} },
      '/v1/staff/users': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_USERS))} },
      '/v1/staff/feedback': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_FEEDBACK))} },
      '/v1/staff/outreach/contacts': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_OUTREACH))} },
      '/v1/staff/newsletters': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_NEWSLETTERS))} },
      '/v1/staff/newsletters/audience-count': { status: 200, body: JSON.stringify({ count: 342 }) },
      '/v1/staff/notifications/prefs': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_NOTIFICATIONS_PREFS))} },
      '/v1/staff/push/subscriptions': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_PUSH_SUBSCRIPTIONS))} },
      '/v1/staff/push/vapid-public-key': { status: 200, body: JSON.stringify({ publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' }) },
      '/v1/staff/audit': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_AUDIT))} },
      '/v1/staff/members': { status: 200, body: ${JSON.stringify(JSON.stringify(MOCK_STAFF))} },
    };
    window.fetch = function(url, opts) {
      opts = opts || {};
      var u = typeof url === 'string' ? url : (url && url.url) || '';
      for (var key in responses) {
        if (u.includes(key)) {
          var r = responses[key];
          return Promise.resolve(new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json' } }));
        }
      }
      return _fetch(url, opts);
    };
  })();`;
}

async function screenshot(page, name) {
  const path = resolve(outDir, name + '.png');
  await page.screenshot({ path, fullPage: false });
  console.log(' shot:', name);
}

async function signIn(page) {
  // Fill in email
  await page.locator('input[type=email]').fill('philip@example.com');
  await page.locator('button[type=submit]').click();
  // Fill in OTP code (mock returns ok for any code)
  await page.locator('input[type=text]').waitFor({ timeout: 5000 });
  await page.locator('input[type=text]').fill('123456');
  await page.locator('button[type=submit]').click();
  // Wait for dashboard to appear
  await page.locator('.stats-grid').waitFor({ timeout: 8000 });
}

async function run() {
  // Find Playwright Chromium
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    // Try local install
    const localPath = fileURLToPath(new URL('../node_modules/playwright', import.meta.url));
    ({ chromium } = await import(localPath + '/index.js'));
  }

  await mkdir(outDir, { recursive: true });
  console.log('Starting local server...');
  const server = createWebsiteServer();
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  console.log(`Server at ${base}`);

  const browser = await chromium.launch({ headless: true });

  try {
    const mockScript = buildMockFetch();

    // -------------------------------------------------------------------------
    // Desktop screenshots (1280x900) - Light mode
    // -------------------------------------------------------------------------
    console.log('\nDesktop light mode:');
    {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        colorScheme: 'light',
      });
      await ctx.addInitScript(mockScript);
      const page = await ctx.newPage();
      page.on('console', m => { if (m.type() === 'error') console.warn('  browser error:', m.text()); });

      await page.goto(base + '/admin');
      await signIn(page);
      await screenshot(page, 'desktop-light-overview');

      // Navigate to each section
      for (const [navText, waitFor, name] of [
        ['Waitlist', '.table-wrap table', 'desktop-light-signups'],
        ['Users', '.table-wrap table', 'desktop-light-users'],
        ['Feedback', '.split-layout', 'desktop-light-feedback'],
        ['Outreach', '.table-wrap table', 'desktop-light-outreach'],
        ['Newsletters', '.table-wrap table', 'desktop-light-newsletters'],
        ['Notifications', '.toggle-row', 'desktop-light-notifications'],
        ['Audit log', '.audit-entry', 'desktop-light-audit'],
      ]) {
        await page.locator('.nav-link', { hasText: navText }).first().click();
        try {
          await page.locator(waitFor).first().waitFor({ timeout: 5000 });
        } catch {
          await page.waitForTimeout(1000);
        }
        await screenshot(page, name);
      }

      await ctx.close();
    }

    // -------------------------------------------------------------------------
    // Desktop screenshots (1280x900) - Dark mode
    // -------------------------------------------------------------------------
    console.log('\nDesktop dark mode:');
    {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        colorScheme: 'dark',
      });
      await ctx.addInitScript(mockScript);
      const page = await ctx.newPage();

      await page.goto(base + '/admin');
      await signIn(page);
      await screenshot(page, 'desktop-dark-overview');

      await page.locator('.nav-link', { hasText: 'Feedback' }).first().click();
      try { await page.locator('.split-layout').waitFor({ timeout: 5000 }); } catch {}
      await screenshot(page, 'desktop-dark-feedback');

      await ctx.close();
    }

    // -------------------------------------------------------------------------
    // Phone screenshots (390x844) - Light mode
    // -------------------------------------------------------------------------
    console.log('\nPhone (390px) light mode:');
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        colorScheme: 'light',
      });
      await ctx.addInitScript(mockScript);
      const page = await ctx.newPage();

      await page.goto(base + '/admin');
      await signIn(page);
      await screenshot(page, 'phone-light-overview');

      // Open menu and navigate to Notifications
      const menuBtn = page.locator('#menu-toggle');
      if (await menuBtn.isVisible()) {
        await menuBtn.click();
        await page.locator('.nav-link', { hasText: 'Notifications' }).first().click();
        try { await page.locator('.toggle-row').first().waitFor({ timeout: 5000 }); } catch {}
        await screenshot(page, 'phone-light-notifications');
        await menuBtn.click();
        await page.locator('.nav-link', { hasText: 'Feedback' }).first().click();
        try { await page.locator('.split-layout').first().waitFor({ timeout: 5000 }); } catch {}
        await screenshot(page, 'phone-light-feedback');
      }

      await ctx.close();
    }

    // -------------------------------------------------------------------------
    // Phone screenshots (360px) - Dark mode
    // -------------------------------------------------------------------------
    console.log('\nPhone (360px) dark mode:');
    {
      const ctx = await browser.newContext({
        viewport: { width: 360, height: 780 },
        colorScheme: 'dark',
      });
      await ctx.addInitScript(mockScript);
      const page = await ctx.newPage();

      await page.goto(base + '/admin');
      await signIn(page);
      await screenshot(page, 'phone-dark-overview');

      await ctx.close();
    }

    // -------------------------------------------------------------------------
    // Sign-in view
    // -------------------------------------------------------------------------
    console.log('\nSign-in view:');
    {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        colorScheme: 'light',
      });
      // No mock - shows real sign-in UI
      const page = await ctx.newPage();
      await page.goto(base + '/admin');
      await page.locator('#sign-in-main h1').waitFor({ timeout: 5000 }).catch(() => {});
      await screenshot(page, 'desktop-light-sign-in');
      await ctx.close();
    }

    // -------------------------------------------------------------------------
    // Non-staff "Not available" view
    // -------------------------------------------------------------------------
    console.log('\nNon-staff view:');
    {
      const notStaffMock = buildMockFetch().replace(
        "'/v1/staff/overview': { status: 200",
        "'/v1/staff/overview': { status: 404"
      );
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        colorScheme: 'light',
      });
      await ctx.addInitScript(notStaffMock);
      const page = await ctx.newPage();
      await page.goto(base + '/admin');
      await page.locator('input[type=email]').fill('notstaff@example.com');
      await page.locator('button[type=submit]').click();
      await page.locator('input[type=text]').waitFor({ timeout: 5000 });
      await page.locator('input[type=text]').fill('123456');
      await page.locator('button[type=submit]').click();
      await page.locator('.not-available').waitFor({ timeout: 5000 }).catch(() => {});
      await screenshot(page, 'desktop-light-not-available');
      await ctx.close();
    }

  } finally {
    await browser.close();
    server.close();
    console.log('\nDone. Screenshots in .shots/admin-evidence/');
  }
}

run().catch(err => { console.error(err); process.exit(1); });
