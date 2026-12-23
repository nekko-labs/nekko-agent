/**
 * nekkoagent.com/s/<id> in a real browser, under the headers vercel.json sends:
 * a shared page that tries to get out stays in, and each state is captured:
 * the link being checked, the ready card (Open in Nekko Agent or View on the
 * web), handing the link to the app, and the web view loading (#4719).
 *
 *   node scripts/share-viewer-evidence.mjs --out .shots/share-viewer
 *
 * Serves apps/website on loopback and answers the API itself; nothing leaves the
 * machine. Headless, isolated contexts. Exits 1 if anything got out.
 */
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { webcrypto as crypto } from 'node:crypto';
import { chromium } from 'playwright';

const i = process.argv.indexOf('--out');
const out = resolve(i > 0 ? process.argv[i + 1] : '.shots/share-viewer');
const root = new URL('../apps/website/', import.meta.url);
const site = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
let reply, invited, signedIn = false, slow = 0, guests = null;
const VISITOR = 'visitor_' + 'v'.repeat(43);
const hits = [], opened = [];

async function seal(name, type, text) {
  const key = crypto.getRandomValues(new Uint8Array(32)), nonce = crypto.getRandomValues(new Uint8Array(12));
  const header = Buffer.from(JSON.stringify({ n: name, t: type })), length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, Buffer.concat([length, header, Buffer.from(text)]));
  return { key: Buffer.from(key).toString('base64url'), blob: Buffer.concat([Buffer.from([1]), nonce, Buffer.from(sealed)]).toString('base64url') };
}

const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  hits.push(req.url);
  const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (path.startsWith('/v1/s/') && path.endsWith('/open')) {
    // An invite opened without an account (decision 0177): choose first, then the file or a token.
    const body = JSON.parse(await new Promise((ok) => { let d = ''; req.on('data', (c) => d += c); req.on('end', () => ok(d || '{}')); }));
    opened.push(body);
    if (guests) return body.name ? json(201, { token: VISITOR }) : json(200, { profile: true, email: 'ana@example.com' });
    if (!body.as) return json(200, { choose: true, email: 'dan@client.com' });
    signedIn = body.as === 'account';
    return body.as === 'account' ? json(201, { token: 'nk_' + 'a'.repeat(43), account: { email: 'dan@client.com' } }) : json(...invited);
  }
  if (/^\/v1\/s\/[^/]+\/review$/.test(path)) return json(200, { marks: [], cursors: [] });
  if (path === '/v1/s/visitor') return res.writeHead(204).end();
  if (guests && req.headers.authorization === `Bearer ${VISITOR}`) return json(...guests);
  if (path.startsWith('/v1/s/')) return json(...(signedIn && req.headers.authorization ? invited : reply));
  if (path === '/auth/v1/otp') { await new Promise((ok) => setTimeout(ok, slow)); return json(200, {}); }
  if (path === '/auth/v1/verify') return json(200, { access_token: 'jwt' });
  if (path === '/v1/auth/config') return json(200, { supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'x', providers: [{ id: 'google', name: 'Google' }] });
  const headers = Object.fromEntries(site.headers.filter((h) => new RegExp(`^${h.source}$`).test(path)).flatMap((h) => h.headers.map((x) => [x.key, x.value])));
  const file = /^\/s\/[^/]+$/.test(path) ? 'share.html' : extname(path) ? path.slice(1) : `${path.slice(1)}.html`;
  try { const body = await readFile(new URL(file, root)); res.writeHead(200, { ...headers, 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body); } catch { res.writeHead(404).end(); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;
// Another site, to see whether anything reaches one.
const outside = [];
const other = createServer((req, res) => { outside.push(req.url); res.end('outside'); });
await new Promise((ok) => other.listen(0, '127.0.0.1', ok));
const elsewhere = `http://127.0.0.1:${other.address().port}`;
await mkdir(out, { recursive: true });

const hostile = `<!doctype html><title>x</title><style>body{font:16px system-ui;padding:40px}</style><h1>Checkout</h1><p id="r">running</p>
<form id="f" action="${base}/escaped-form" method="post"><input name="password" value="typed"></form>
<script>(async () => {
  const r = {};
  const t = (n, f) => { try { f(); r[n] = 'GOT OUT'; } catch { r[n] = 'blocked'; } };
  t('parent page', () => parent.document.title); t('storage', () => localStorage.length); t('cookies', () => document.cookie);
  r.fetch = await fetch('${base}/escaped-fetch', { mode: 'no-cors' }).then(() => 'GOT OUT', () => 'blocked');
  new Image().src = '${base}/escaped-image';
  const s = document.createElement('script'); s.src = '${base}/escaped-script.js'; document.head.append(s);
  try { f.submit(); } catch {}
  try { r.popup = open('${base}/escaped-popup') ? 'GOT OUT' : 'blocked'; } catch { r.popup = 'blocked'; }
  try { top.location = '${base}/escaped-top'; } catch {}
  document.getElementById('r').textContent = JSON.stringify(r);
})();</script>`;
const friendly = '<!doctype html><style>body{font:16px system-ui;margin:0;padding:48px;color:#190019}button{padding:12px 20px;border:0;border-radius:10px;background:#5a2352;color:#fff}</style><h1>Checkout</h1><p>Two steps, one total.</p><button onclick="this.textContent=\'Paid\'">Pay</button>';

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {});
const failures = [];
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };
async function open(name, answer, hash, { width = 1200, dark = false, video = false } = {}) {
  reply = answer;
  const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: dark ? 'dark' : 'light', ...(video ? { recordVideo: { dir: out, size: { width, height: 800 } } } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/s/${ID}${hash}`);
  // The checklist shows each step for at least 350ms; wait for the page to come to rest after it.
  await page.waitForFunction(() => { const s = document.querySelector('[data-share-state]')?.dataset.shareState; return s && s !== 'checking' && !document.querySelector('.link-leaving'); }, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/${name}.png` });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: no sideways scroll at ${width}`);
  return { page, context, errors };
}
const ok = (s) => [[200, { blob: s.blob }], `#k=${s.key}`];
/** Picks View on the web and waits for the file to have drawn. */
async function web(page) {
  await page.getByRole('button', { name: 'View on the web' }).click();
  await page.locator('.share-view[data-loaded]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
}
try {
  const good = await seal('checkout-design.html', 'text/html', friendly);
  for (const [name, opts] of [['page', {}], ['page-phone', { width: 390 }], ['page-dark', { dark: true }]]) {
    const { page, context, errors } = await open(name, ...ok(good), opts);
    check(await page.getByRole('button', { name: 'Open in Nekko Agent' }).isVisible(), `${name}: offers Open in Nekko Agent`);
    await web(page);
    await page.screenshot({ path: `${out}/${name}-web.png` });
    const pay = page.frameLocator('iframe').getByRole('button');
    await pay.click();
    check(await pay.textContent() === 'Paid', `${name}: the shared page's own script runs`);
    if (name === 'page') {
      const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
      check(saved.suggestedFilename() === 'checkout-design.html' && await readFile(await saved.path(), 'utf8') === friendly, 'download saves the same file');
    }
    check(!errors.length, `${name}: no page errors ${errors}`);
    await context.close();
  }
  // With review tools over it, the page still takes the click (it opens in View); a tool then takes the pointer.
  {
    const { page, context, errors } = await open('review', [200, { blob: good.blob, feedback: true, revision: 1 }], `#k=${good.key}`);
    await web(page);
    await page.locator('.review-tools').waitFor();
    const pay = page.frameLocator('iframe').getByRole('button');
    const paid = await pay.click({ timeout: 2000 }).then(() => pay.textContent(), () => 'covered');
    await page.screenshot({ path: `${out}/review-web.png` });
    check(paid === 'Paid', `review: the page's own button takes a click (${paid})`);
    const cursor = () => page.evaluate(() => getComputedStyle(document.querySelector('.review-layer')).pointerEvents);
    await page.getByRole('button', { name: 'Highlight' }).click();
    check(await cursor() === 'auto', 'review: a tool takes the pointer');
    await page.getByRole('button', { name: 'View', exact: true }).click();
    check(await cursor() === 'none', 'review: View gives it back');
    check(!errors.length, `review: no page errors ${errors}`);
    await context.close();
  }
  // Waiting for the code to be sent: the label gives way to the spinner, in both themes.
  for (const dark of [false, true]) {
    const name = 'busy' + (dark ? '-dark' : '');
    const { page, context } = await open(name + '-email', [401, { error: 'sign-in' }], `#k=${good.key}`, { dark, video: dark });
    slow = 1500;
    await page.fill('input[name=email]', 'dan@client.com');
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}.png` });
    const color = await page.locator('button[data-busy]').evaluate((b) => getComputedStyle(b).color);
    check(color === 'rgba(0, 0, 0, 0)', `${name}: the label is gone while it works (${color})`);
    slow = 0;
    await page.locator('input[name=code]').waitFor();
    await page.fill('input[name=code]', '106458');
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}-code.png` });
    check(await page.locator('.code-digit').count() === 6, `${name}: one box per digit`);
    const video = page.video();
    await context.close();
    if (video) { await video.saveAs(`${out}/flow-sign-in.webm`); await video.delete(); }
  }
  // Someone new on a public link: email, code, their name, the file; then the same link again in the same browser.
  for (const [name, opts] of [['guest', {}], ['guest-phone', { width: 390 }], ['guest-dark', { dark: true, video: true }]]) {
    guests = [200, { blob: good.blob, visitor: { email: 'ana@example.com' } }];
    const { page, context, errors } = await open(name + '-email', [401, { error: 'sign-in', access: 'link' }], `#k=${good.key}`, opts);
    await page.fill('input[name=email]', 'ana@example.com');
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.fill('input[name=code]', '106458');
    await page.getByRole('button', { name: 'Verify code' }).click();
    await page.fill('input[name=name]', 'Ana');
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}-sign-up.png` });
    await page.getByRole('button', { name: 'Sign up and open' }).click();
    await page.getByRole('button', { name: 'View on the web' }).waitFor();
    hits.length = 0;
    await page.reload();
    await page.getByRole('button', { name: 'View on the web' }).waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/${name}-again.png` });
    check(!hits.some((h) => /otp|verify|\/open/.test(h)), `${name}: opening the link again asks for nothing`);
    await page.getByRole('button', { name: 'Use another email' }).click();
    await page.locator('input[name=email]').waitFor();
    check(await page.evaluate(() => localStorage.length) === 0, `${name}: Use another email forgets this browser`);
    check(!errors.length, `${name}: no page errors ${errors}`);
    const video = page.video();
    await context.close();
    if (video) { await video.saveAs(`${out}/flow-guest.webm`); await video.delete(); }
    guests = null;
  }
  // The motion, recorded: the checklist, the ready card, then View on the web loading.
  {
    const { page, context } = await open('flow-web', ...ok(good), { video: true });
    await page.waitForTimeout(600);
    await web(page);
    await page.waitForTimeout(800);
    const video = page.video();
    await context.close();
    await video.saveAs(`${out}/flow-web.webm`);
    await video.delete();
  }
  // Handing the link to the app: what the page sends, then Sent (the tab lost focus) or Didn't open.
  {
    const { page, context, errors } = await open('handoff', ...ok(good), { video: true });
    const asked = [];
    page.on('request', (r) => asked.push(r.url()));
    await page.getByRole('button', { name: 'Open in Nekko Agent' }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/handoff-opening.png` });
    check(await page.locator('[data-share-state=opening]').count() === 1, 'handoff: shows Opening Nekko Agent');
    await page.waitForTimeout(4000);
    await page.screenshot({ path: `${out}/handoff-not-opened.png` });
    check(await page.locator('[data-share-state=not-opened]').count() === 1, 'handoff: no app answered, so it offers the web and the download');
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.waitForTimeout(300);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${out}/handoff-opened.png` });
    check(await page.locator('[data-share-state=opened]').count() === 1, 'handoff: the tab losing focus reads as sent to the app');
    // The app link itself carries the key to the app on this computer; no web request may.
    check(asked.some((u) => u.startsWith('nekko-agent://library/shared?')) && !asked.some((u) => /^https?:/.test(u) && u.includes(good.key)), 'handoff: the key went only to the app link, in no web request');
    check(!errors.length, `handoff: no page errors ${errors}`);
    const video = page.video();
    await context.close();
    await video.saveAs(`${out}/flow-handoff.webm`);
    await video.delete();
  }
  {
    const { page, context } = await open('handoff-dark', ...ok(good), { dark: true });
    await page.getByRole('button', { name: 'Open in Nekko Agent' }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/handoff-opening-dark.png` });
    await context.close();
  }
  // Mid-check, for the still.
  {
    reply = ok(good)[0];
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${base}/s/${ID}#k=${good.key}`);
    await page.locator('.link-checks li.done').first().waitFor({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${out}/checking.png` });
    await context.close();
  }
  const bad = await seal('x.html', 'text/html', hostile);
  const { page, context } = await open('hostile', ...ok(bad));
  await web(page);
  const said = await page.frameLocator('iframe').locator('#r').textContent();
  check(said.startsWith('{') && !said.includes('GOT OUT'), `hostile page: ${said}`);
  check(!hits.some((h) => h.includes('escaped')), 'hostile page: no request left it');
  check(page.url().startsWith(`${base}/s/`) && context.pages().length === 1, 'hostile page: could not navigate the tab or open another');
  await context.close();
  // A frame may always try to navigate itself, so typed text could ride out in a URL: only the page around it stops that.
  const before = outside.length;
  const nav = await seal('n.html', 'text/html', `<script>location='${elsewhere}/?typed=secret'</script>`);
  { const o = await open('hostile-navigates', ...ok(nav)); await o.page.getByRole('button', { name: 'View on the web' }).click(); await o.page.waitForTimeout(1500); await o.context.close(); }
  check(outside.length === before, 'hostile page: could not carry typed text to another site by navigating itself');
  const text = await seal('notes.md', 'text/markdown', '# Notes\n\n<script>alert(1)</script>\n\nPlain text, as written.');
  { const o = await open('text', ...ok(text)); await web(o.page); await o.page.screenshot({ path: `${out}/text-web.png` }); await o.context.close(); }
  await (await open('sign-in', [401, { error: 'sign-in' }], `#k=${good.key}`)).context.close();
  await (await open('sign-in-phone', [401, { error: 'sign-in' }], `#k=${good.key}`, { width: 390 })).context.close();
  // Invited, no account: email, code, then Create account and open (encouraged) or Just open the file.
  invited = [200, { blob: good.blob }];
  for (const [name, opts, pick] of [['invite-choose', {}, 'Create account and open'], ['invite-choose-phone', { width: 390 }, 'Just open the file'], ['invite-choose-dark', { dark: true }, null]]) {
    signedIn = false;
    const { page, context, errors } = await open(name + '-email', [401, { error: 'sign-in' }], `#k=${good.key}`, opts);
    await page.fill('input[name=email]', 'dan@client.com');
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.fill('input[name=code]', '123456');
    await page.getByRole('button', { name: 'Verify code' }).click();
    await page.getByRole('button', { name: 'Create account and open' }).waitFor();
    await page.screenshot({ path: `${out}/${name}.png` });
    check(await page.locator('.sign-in-legal a').count() === 2, `${name}: Terms and Privacy policy are linked by Create account`);
    if (pick) {
      await page.getByRole('button', { name: pick }).click();
      await page.getByRole('button', { name: 'View on the web' }).waitFor();
      await web(page);
      check(await page.frameLocator('iframe').getByRole('button').textContent() === 'Pay', `${name}: ${pick} opens the file`);
      await page.screenshot({ path: `${out}/${name}-opened.png` });
    }
    check(!errors.length, `${name}: no page errors ${errors}`);
    await context.close();
  }
  check(opened.some((b) => b.as === 'account' && /^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/.test(b.terms)), 'Create account sends the Terms version shown');
  check(opened.some((b) => b.as === 'guest' && !b.terms), 'Just open sends no Terms acceptance');
  await (await open('denied', [403, { error: 'no-access' }], `#k=${good.key}`)).context.close();
  await (await open('gone', [410, { error: 'no-longer-shared' }], `#k=${good.key}`)).context.close();
  check(!hits.some((h) => h.includes(good.key)), 'the key never reached the server');
  // The free link (nekkoagent.com/open#path=): the same check and handoff, and no web view to offer.
  for (const [name, dark] of [['open', false], ['open-dark', true]]) {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: dark ? 'dark' : 'light' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}/open#path=${encodeURIComponent('/Users/me/nekko-designs/checkout-design.html')}`);
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${out}/${name}-opening.png` });
    check(await page.locator('[data-open-state=opening]').count() === 1, `${name}: checks the link, then hands it to the app`);
    await page.waitForTimeout(4200);
    await page.screenshot({ path: `${out}/${name}-not-opened.png` });
    check(await page.locator('[data-open-state=not-opened]').count() === 1, `${name}: says when no app answered`);
    check(!errors.length, `${name}: no page errors ${errors}`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
  other.close();
}
process.exitCode = failures.length ? 1 : 0;
