/**
 * Headless visual evidence for the cloud coming-soon and waitlist flow (#4628).
 * Usage: node scripts/cloud-coming-soon-evidence.mjs
 * Writes screenshots to .shots/cloud-coming-soon/
 *
 * Captures:
 *   account-coming-soon-{desktop|mobile}-{light|dusk}.png  (initial waitlist state)
 *   account-coming-soon-prefilled-{desktop|mobile}-{light|dusk}.png (after 403 via beta tester path)
 *   account-waitlist-success-{desktop|mobile}-{light|dusk}.png (after submitting email)
 *   pricing-waitlist-{desktop|mobile}-{light|dusk}.png  (pricing CTA in waitlist mode)
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../apps/website/', import.meta.url));
const outDir = fileURLToPath(new URL('../.shots/cloud-coming-soon/', import.meta.url));

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.gif': 'image/gif',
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

/**
 * Build a fetch-intercept script.
 * mode 'waitlist': availability returns waitlist (page goes directly to coming-soon).
 * mode 'account-not-available': availability returns waitlist, session POST returns 403.
 */
function buildMock(mode) {
  const availJson = JSON.stringify({ signups: 'waitlist' });
  return `(function() {
    var _fetch = window.fetch.bind(window);
    window.fetch = function(url, opts) {
      opts = opts || {};
      var u = typeof url === 'string' ? url : (url && url.url) || '';
      if (u.includes('/v1/cloud/availability')) {
        return Promise.resolve(new Response(${JSON.stringify(availJson)}, {status:200,headers:{'content-type':'application/json'}}));
      }
      if (u.includes('/v1/billing/plans')) {
        return Promise.resolve(new Response(JSON.stringify({plans:[]}),{status:200,headers:{'content-type':'application/json'}}));
      }
      if (u.includes('/v1/auth/config')) {
        return Promise.resolve(new Response(JSON.stringify({supabaseUrl:'https://mock.supabase.co',supabaseAnonKey:'mock-key',providers:[]}),{status:200,headers:{'content-type':'application/json'}}));
      }
      if (u.includes('supabase.co/auth/v1/otp')) {
        return Promise.resolve(new Response('{}',{status:200,headers:{'content-type':'application/json'}}));
      }
      if (u.includes('supabase.co/auth/v1/verify')) {
        return Promise.resolve(new Response(JSON.stringify({access_token:'mock-token'}),{status:200,headers:{'content-type':'application/json'}}));
      }
      if (u.includes('/v1/auth/session') && opts.method === 'POST') {
        ${mode === 'account-not-available'
          ? `return Promise.resolve(new Response(JSON.stringify({error:'account-not-available',message:'Account not available.'}),{status:403,headers:{'content-type':'application/json'}}));`
          : `return Promise.resolve(new Response(JSON.stringify({token:'mock-tok',account:{id:'u1',email:'user@example.com',plan:'free',canSync:false}}),{status:201,headers:{'content-type':'application/json'}}));`
        }
      }
      if (u.includes('/v1/signups') && opts && opts.method === 'POST') {
        return Promise.resolve(new Response('{}',{status:201,headers:{'content-type':'application/json'}}));
      }
      return _fetch(url, opts);
    };
  })();`;
}

async function shot(page, name) {
  const path = resolve(outDir, name + '.png');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  await page.screenshot({ path, fullPage: false });
  console.log('  wrote', name + '.png');
}

async function run() {
  await mkdir(outDir, { recursive: true });

  const server = createWebsiteServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  console.log(`Serving website at ${base}`);

  const browser = await chromium.launch({ headless: true });

  const viewports = [
    { name: 'desktop', width: 1280, height: 800 },
    { name: 'mobile', width: 390, height: 844 },
  ];
  const themes = [
    { name: 'light', cs: 'light', ds: null },
    { name: 'dusk', cs: 'dark', ds: 'dusk' },
  ];

  // 1. Account page: initial coming-soon (availability = waitlist)
  console.log('\n1. Account page: initial coming-soon (availability=waitlist)');
  for (const vp of viewports) {
    for (const th of themes) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: th.cs });
      const page = await ctx.newPage();
      if (th.ds) await page.addInitScript(`document.documentElement.setAttribute('data-ds-theme','${th.ds}')`);
      await page.addInitScript(buildMock('waitlist'));
      await page.goto(base + '/account');
      await page.waitForSelector('.soon', { timeout: 5000 }).catch(() => {});
      await shot(page, `account-coming-soon-${vp.name}-${th.name}`);
      await ctx.close();
    }
  }

  // 2. Account page: coming-soon prefilled after 403 (beta tester clicked "Sign in", got 403)
  console.log('\n2. Account page: coming-soon prefilled after 403');
  for (const vp of viewports) {
    for (const th of themes) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: th.cs });
      const page = await ctx.newPage();
      if (th.ds) await page.addInitScript(`document.documentElement.setAttribute('data-ds-theme','${th.ds}')`);
      await page.addInitScript(buildMock('account-not-available'));
      await page.goto(base + '/account');
      try {
        // Coming-soon shows immediately because availability=waitlist
        await page.waitForSelector('.soon', { timeout: 4000 });
        // Click "Sign in" to bypass and try sign-in
        await page.click('.soon-signin button');
        // Sign-in form appears - fill email
        const emailInput = page.locator('input[type="email"]');
        await emailInput.waitFor({ timeout: 3000 });
        await emailInput.fill('beta@example.com');
        await page.locator('form button[type="submit"]').click();
        // OTP code step
        const codeInput = page.locator('input[type="text"]');
        await codeInput.waitFor({ timeout: 3000 });
        await codeInput.fill('123456');
        await page.locator('form button[type="submit"]').last().click();
        // After 403, coming-soon re-appears with prefilled email
        await page.waitForSelector('h1:has-text("You don\'t have an invite yet")', { timeout: 3000 });
        await page.waitForTimeout(500);
      } catch (e) {
        console.warn('  prefill flow incomplete:', e.message.slice(0, 100));
      }
      await shot(page, `account-coming-soon-prefilled-${vp.name}-${th.name}`);
      await ctx.close();
    }
  }

  // 3. Account page: success state after submitting waitlist email
  console.log('\n3. Account page: waitlist success state');
  for (const vp of viewports) {
    for (const th of themes) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: th.cs });
      const page = await ctx.newPage();
      if (th.ds) await page.addInitScript(`document.documentElement.setAttribute('data-ds-theme','${th.ds}')`);
      await page.addInitScript(buildMock('waitlist'));
      await page.goto(base + '/account');
      try {
        // Wait for coming-soon form
        await page.waitForSelector('.soon form', { timeout: 4000 });
        const emailInput = page.locator('.soon form input[type="email"]');
        await emailInput.fill('interest@example.com');
        // Click "Join the waitlist"
        await page.locator('.soon form button[type="submit"]').click();
        // Wait for "Check your email"
        await page.waitForSelector('h1:has-text("Check your email")', { timeout: 3000 });
        await page.waitForTimeout(400);
      } catch (e) {
        console.warn('  success flow incomplete:', e.message.slice(0, 100));
      }
      await shot(page, `account-waitlist-success-${vp.name}-${th.name}`);
      await ctx.close();
    }
  }

  // 4. Pricing page: waitlist mode CTA ("Coming soon" price, "Join the waitlist" button)
  console.log('\n4. Pricing page: waitlist mode CTA');
  for (const vp of viewports) {
    for (const th of themes) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: th.cs });
      const page = await ctx.newPage();
      if (th.ds) await page.addInitScript(`document.documentElement.setAttribute('data-ds-theme','${th.ds}')`);
      await page.addInitScript(buildMock('waitlist'));
      await page.goto(base + '/pricing');
      await page.waitForSelector('[data-pricing-tiers]', { timeout: 5000 }).catch(() => {});
      await shot(page, `pricing-waitlist-${vp.name}-${th.name}`);
      await ctx.close();
    }
  }

  await browser.close();
  server.close();
  console.log('\nDone. Screenshots in .shots/cloud-coming-soon/');
}

run().catch(e => { console.error(e); process.exit(1); });
