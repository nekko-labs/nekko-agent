/**
 * nekkoagent.com/s/<id> while someone edits the file (#2751): a headless browser watches as the real client
 * types into the real Nekko Cloud service on this machine, under the headers vercel.json sends.
 *
 *   (cd apps/nekko-agent-api && npm ci && npm run build)
 *   node scripts/share-live-evidence.mjs --out .shots/share-live      # NEKKO_LIVE_OFF=1: the switch off, for "before"
 *
 * Nothing leaves the machine. Exits 1 if a check fails.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { writeLiveShare } from './build-live-share.mjs';

const i = process.argv.indexOf('--out');
const out = resolve(i > 0 ? process.argv[i + 1] : '.shots/share-live');
const OFF = !!process.env.NEKKO_LIVE_OFF;
await mkdir(out, { recursive: true });
await writeLiveShare();
const TEXT = '# Launch plan\n\nWe launch on September 18.\n\n## Before launch\n\n- Write the announcement\n- Record the demo\n- Ask three customers for a quote\n';
const service = spawn(process.execPath, [fileURLToPath(new URL('../apps/desktop/scripts/shared-live-server.mjs', import.meta.url))], { env: { ...process.env, NEKKO_LIVE_FILE: JSON.stringify({ name: 'launch-plan.md', type: 'text/markdown', text: TEXT }) }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
const cloud = JSON.parse(await new Promise((ok, no) => { let s = ''; service.stdout.on('data', (d) => { s += d; if (s.includes('\n')) ok(s.split('\n')[0]); }); service.on('exit', () => no(new Error('the service stopped'))); }));

const root = new URL('../apps/website/', import.meta.url);
const site = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const asked = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  asked.push(req.url);
  if (path.startsWith('/v1/')) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const r = await fetch(cloud.base + req.url, { method: req.method, headers: { ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}), ...(chunks.length ? { 'content-type': 'application/json' } : {}) }, body: chunks.length ? Buffer.concat(chunks) : undefined });
    return res.writeHead(r.status, { 'content-type': 'application/json' }).end(r.status === 204 ? undefined : Buffer.from(await r.arrayBuffer()));
  }
  // The live address in the site's own policy, as this machine's service: if the policy left it out, the socket would be refused.
  const headers = Object.fromEntries(site.headers.filter((h) => new RegExp(`^${h.source}$`).test(path)).flatMap((h) => h.headers.map((x) => [x.key, x.value.replace('wss://nekko-agent-api.fly.dev', cloud.base.replace('http', 'ws'))])));
  const file = /^\/s\/[^/]+$/.test(path) ? 'share.html' : extname(path) ? path.slice(1) : `${path.slice(1)}.html`;
  try { const body = await readFile(new URL(file, root)); res.writeHead(200, { ...headers, 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body); } catch { res.writeHead(404).end(); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;

const { LiveShare, LiveRefused } = await import(new URL('live-share.js', root));
const as = (who, method, path, body) => fetch(cloud.base + path, { method, headers: { authorization: `Bearer ${cloud.people[who].token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const editor = (who) => new LiveShare({ share: cloud.id, key: cloud.key, text: TEXT, base: TEXT, on() {}, async connect(resume) { const r = await as(who, 'POST', `/v1/s/${cloud.id}/live`, resume ? { resume } : {}); if (!r.ok) throw new LiveRefused(r.status); return r.json(); } });
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const failures = [];
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {});
async function visit(name, { width = 1200, dark = false, video = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 720 }, colorScheme: dark ? 'dark' : 'light', ...(video ? { recordVideo: { dir: out, size: { width, height: 720 } } } : {}) });
  await context.addInitScript((t) => localStorage.setItem('nekko-share-visitor', t), cloud.visitor);
  const page = await context.newPage();
  const errors = [], sockets = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('websocket', (s) => { sockets.push(s.url()); });
  await page.goto(`${base}/s/${cloud.id}#k=${cloud.key}`);
  await page.getByRole('button', { name: 'View on the web' }).click();
  await page.locator('.share-view[data-loaded]').waitFor();
  return { context, page, errors, sockets, name, text: () => page.evaluate(() => { const p = document.querySelector('.share-text').cloneNode(true); p.querySelectorAll('.live-caret').forEach((c) => c.remove()); return p.textContent; }) };
}
const until = async (what, run) => { for (let t = 0; t < 8000; t += 50) { if (await run()) return true; await sleep(50); } check(false, what); return false; };
const people = [];
try {
  if (OFF) {
    const v = await visit('off');
    await sleep(1500);
    await v.page.screenshot({ path: `${out}/web-off.png` });
    check(!v.sockets.length && !asked.some((u) => u.endsWith('/live') || u.includes('live-share')), 'off: nothing connects and nothing more loads');
    check(!v.errors.length, `off: no page errors ${v.errors}`);
  } else {
    const dana = editor('dana'), sam = editor('sam');
    people.push(dana, sam);
    await until('editors are live', () => dana.status === 'live' && sam.status === 'live');
    const v = await visit('live', { video: true });
    await until('the page is live', () => v.page.locator('.live-chip').isVisible());
    let at = TEXT.indexOf('demo') + 4;
    sam.select(TEXT.indexOf('18.') + 2, TEXT.indexOf('18.') + 2);
    for (const ch of ' with Priya') { dana.edit(dana.text.slice(0, at) + ch + dana.text.slice(at)); at++; dana.select(at, at); await sleep(110); }
    const ask = dana.text.indexOf('three');
    dana.select(ask, ask + 'three customers'.length);
    await until('the page shows what Dana typed', async () => (await v.text()) === dana.text);
    await until('and where', async () => (await v.page.locator('.share-text mark').textContent().catch(() => '')) === 'three customers');
    await v.page.screenshot({ path: `${out}/web-live.png` });
    check(await v.page.locator('.live-chip').textContent() === 'Live with Dana Reyes and Owner' || await v.page.locator('.live-chip').textContent() === 'Live with Owner and Dana Reyes', `says who is here (${await v.page.locator('.live-chip').textContent()})`);
    check(await v.page.locator('.share-text[contenteditable], .share-text textarea').count() === 0, 'the page has nowhere to type');
    // What Download hands the browser, read in the page: some machines keep a script from opening the saved file.
    await v.page.evaluate(() => { const make = URL.createObjectURL; URL.createObjectURL = (b) => { window.handed = b.text(); return make.call(URL, b); }; });
    await v.page.getByRole('button', { name: 'Download' }).click();
    check(await v.page.evaluate(() => window.handed) === dana.text, 'Download gives the text as it is now');
    // Someone writes markup: it stays text.
    dana.edit(dana.text + '<img src=x onerror="document.title=\'out\'">');
    await until('markup arrives as text', async () => (await v.text()).includes('onerror'));
    check(await v.page.locator('.share-text img').count() === 0, 'markup typed by an editor stays text');
    for (const [name, opts] of [['web-live-phone', { width: 390 }], ['web-live-dark', { dark: true }]]) {
      const o = await visit(name, opts);
      await until(`${name}: live`, () => o.page.locator('.live-chip').isVisible());
      await sleep(300);
      await o.page.screenshot({ path: `${out}/${name}.png` });
      check(await o.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: no sideways scroll`);
      check(!o.errors.length, `${name}: no page errors ${o.errors}`);
      await o.context.close();
    }
    // The owner stops sharing with the visitor: the page keeps the last text and hears no more.
    await as('sam', 'PUT', `/v1/shares/${cloud.id}/people`, { people: [{ email: cloud.people.dana.email, role: 'editor' }] });
    await sleep(300);
    const last = await v.text();
    dana.edit('After they were removed\n' + dana.text);
    await sleep(700);
    check(await v.text() === last, 'someone removed sees nothing typed after that');
    check(!asked.some((u) => u.includes(cloud.key)), 'the key never reached a server');
    const errors = v.errors.filter((e) => !/403/.test(e));
    check(!errors.length, `live: no page errors ${errors}`);
    const video = v.page.video();
    await v.context.close();
    await video.saveAs(`${out}/web-live.webm`);
    await video.delete();
  }
} finally {
  for (const p of people) await p.leave();
  await browser.close();
  server.close();
  service.stdin.end();
  service.kill();
}
process.exit(failures.length ? 1 : 0);
