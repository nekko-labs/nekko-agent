// Visual evidence for a stopped dev server behind a chat link (#4740): the real ChatArtifacts cards
// against a real loopback dev server that this script starts and stops, probed by the real
// `probeLoopbackLink`. Hidden Chromium, nothing on screen, no app and no profile.
//
//   node apps/desktop/scripts/live-link-restart-evidence.cjs        -> .shots/live-link-restart/<LABEL or after>/
//
// PROBE_MODULE=<packages/profile/dist/html-preview.js> borrows the probe when the revision has none.
// LABEL=before names the folder when run on the base revision. CHROMIUM=<chrome.exe> picks the browser.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const repo = path.resolve(__dirname, '../../..');
const nodeModules = [path.join(repo, 'node_modules'), path.resolve(repo, '../../node_modules'), path.resolve(repo, '../../../node_modules')].find((p) => fs.existsSync(p));
const need = (m) => require(require.resolve(m, { paths: [nodeModules] }));
const label = process.env.LABEL || 'after';
const out = path.join(repo, '.shots/live-link-restart', label);
const DEV_PORT = 45173;
const PAGE_PORT = 45174;

const DESIGN = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#f7f3f7;color:#241426}
header{padding:28px 40px;background:#fff;border-bottom:1px solid #eadfea;font-weight:600;font-size:22px}
main{padding:40px;display:grid;grid-template-columns:repeat(3,1fr);gap:24px}
.p{background:#fff;border-radius:16px;padding:24px;box-shadow:0 6px 24px #4b1d4a14}.p b{font-size:32px;display:block;margin:8px 0}
.p.hl{background:#4b1d4a;color:#fff}button{margin-top:16px;border:0;border-radius:10px;padding:10px 18px;background:#e9d5ea;font:inherit}
</style></head><body><header>Checkout design</header><main>
<div class="p"><div>Free</div><b>$0</b>The whole app<br><button>Download</button></div>
<div class="p hl"><div>Pro</div><b>$12</b>Every device<br><button>Get Pro</button></div>
<div class="p"><div>Enterprise</div><b>Talk to us</b>Seats and SSO<br><button>Email us</button></div></main></body></html>`;

function listen(port, handler) {
  return new Promise((resolve, reject) => {
    const s = http.createServer(handler);
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}
const stop = (s) => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()); });

async function build() {
  const renderer = path.join(repo, 'apps/desktop/src/renderer').replaceAll('\\', '/');
  const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatArtifacts } from '${renderer}/components/ChatArtifacts';
import { chatArtifacts } from '${renderer}/chatArtifacts';
const q = new URLSearchParams(location.search);
const route = q.get('route') || '/pricing';
const known = q.get('known') ? [q.get('known')] : [];
window.nekko = new Proxy({
  probePreviewLink: (u) => window.__probe(u),
  serveHtmlPreview: async () => ({ id: 'p1', url: 'http://127.0.0.1:${PAGE_PORT}/design/index.html' }),
  releaseHtmlPreview: async () => {},
  htmlPreviewAlive: async () => true,
  readFile: async () => ({ content: '', binary: false, truncated: false }),
  listDir: async () => [],
}, { get(t, k) { return k in t ? t[k] : async () => null; } });
function App() {
  const [working, setWorking] = React.useState(false);
  window.__setWorking = setWorking;
  const artifacts = chatArtifacts('The preview is ready: [Pricing page](http://localhost:${DEV_PORT}' + route + ')');
  return <div style={{ background: 'var(--paper)', minHeight: '100vh', padding: '24px 32px' }}>
    <div style={{ maxWidth: 560, margin: '0 auto' }}>
      <p className="text-sm text-ink" style={{ marginBottom: 8 }}>The preview is ready. Open the pricing page to check the three plans.</p>
      <ChatArtifacts artifacts={artifacts} sessionId="s1" knownPaths={known} working={working} />
    </div></div>;
}
createRoot(document.getElementById('root')).render(<App />);
`;
  fs.writeFileSync(path.join(out, 'entry.tsx'), entry);
  await need('esbuild').build({ entryPoints: [path.join(out, 'entry.tsx')], bundle: true, format: 'iife', jsx: 'automatic', outfile: path.join(out, 'fixture.js'),
    nodePaths: [nodeModules], alias: { '@nekko-agent/shared': path.join(repo, 'packages/shared/src/index.ts') },
    loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.css': 'css' } });
  const stylesPath = path.join(repo, 'apps/desktop/src/renderer/styles.css');
  const css = await need('postcss')([need('@tailwindcss/postcss')({ base: repo })]).process(fs.readFileSync(stylesPath, 'utf8'), { from: stylesPath });
  fs.writeFileSync(path.join(out, 'style.css'), css.css);
  fs.writeFileSync(path.join(out, 'index.html'), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>');
}

async function main() {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  await build();
  const { probeLoopbackLink } = await import(require('node:url').pathToFileURL(process.env.PROBE_MODULE || path.join(repo, 'packages/profile/dist/html-preview.js')).href);
  const pages = await listen(PAGE_PORT, (req, res) => {
    if (req.url.startsWith('/design/')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(DESIGN); }
    const file = path.join(out, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html');
    if (!file.startsWith(out) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html' });
    fs.createReadStream(file).pipe(res);
  });
  const devHandler = (_, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(DESIGN); };
  let dev = await listen(DEV_PORT, devHandler);
  const browser = await need('playwright').chromium.launch({ headless: true, executablePath: process.env.CHROMIUM || undefined });
  const errors = [];
  const checks = [];
  const expectThat = (name, ok) => { checks.push({ name, ok: !!ok }); if (!ok) console.error('FAILED:', name); };
  try {
    const open = async (query = '') => {
      const ctx = await browser.newContext({ viewport: { width: 760, height: 360 }, deviceScaleFactor: 2 });
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errors.push(String(e)));
      await p.exposeFunction('__probe', (u) => probeLoopbackLink(u, 600));
      await p.goto(`http://127.0.0.1:${PAGE_PORT}/index.html?${query}`);
      await p.waitForSelector('[data-live-preview], [data-render-card]', { timeout: 6000 }).catch(async (e) => { console.error(errors, await p.evaluate(() => document.body.innerText.slice(0, 300))); throw e; });
      return { p, ctx };
    };
    const shot = async (p, name, settle = 700) => { await p.waitForTimeout(settle); await p.screenshot({ path: path.join(out, `${name}.png`) }); };
    const phase = (p) => p.getAttribute('[data-live-preview]', 'data-live-phase');
    const focus = (p) => p.evaluate(() => window.dispatchEvent(new Event('focus')));

    // 1. The server answers: the plain link it always was.
    const a = await open();
    await a.p.waitForTimeout(500);
    await shot(a.p, '01-up');
    // 2. It stops with the chat; the link stays. The window coming back notices.
    await stop(dev);
    await focus(a.p);
    await a.p.waitForTimeout(1200);
    await shot(a.p, '02-stopped');
    if (label !== 'before') {
      expectThat('stopped state is shown', await a.p.$('[data-live-stopped]'));
      // 3. Ask Nekko: progress while the chat works, then while waiting for the address.
      await a.p.click('[data-live-restart]');
      await a.p.evaluate(() => window.__setWorking(true));
      await a.p.waitForSelector('[data-live-progress]');
      await shot(a.p, '03-starting-chat-working', 900);
      await a.p.evaluate(() => window.__setWorking(false));
      await shot(a.p, '04-starting-waiting-for-address', 900);
      // 4. The agent's server is back: the card becomes the live link again.
      dev = await listen(DEV_PORT, devHandler);
      await a.p.waitForSelector('[data-live-phase=up]', { timeout: 8000 });
      expectThat('recovered card is the live link', await a.p.$('a[data-live-preview]'));
      await shot(a.p, '05-recovered', 900);
      await a.ctx.close();
      // 5. No way back, and no file to serve: a clear dead state, never a blank frame.
      await stop(dev);
      const d = await open('route=/never-made');
      await d.p.waitForSelector('[data-live-stopped]');
      expectThat('no blank frame', !(await d.p.$('iframe')));
      await shot(d.p, '06-dead-state-no-file');
      await d.ctx.close();
    } else {
      await a.ctx.close();
    }
    // 6. The link names a design the chat made: the app serves that file instead.
    if (dev.listening) await stop(dev);
    const f = await open('route=/nekko-designs/checkout-design.html&known=' + encodeURIComponent('C:/demo/nekko-designs/checkout-design.html'));
    await f.p.waitForTimeout(1500);
    await shot(f.p, label === 'before' ? '03-link-to-stopped-design' : '07-fallback-renders-the-design', 1200);
    if (label !== 'before') expectThat('fallback renders the design', await f.p.$('[data-render-thumb] iframe'));
    await f.ctx.close();
  } finally {
    await browser.close();
    await stop(pages);
    if (dev.listening) await stop(dev);
  }
  console.log(JSON.stringify({ label, checks, errors }, null, 2));
  if (checks.some((c) => !c.ok) || errors.length) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
