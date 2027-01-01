// Hidden renderer-only evidence for Copy link and Share… on chat
// artifact cards (#4738, #4739): the right-click menu, and the Share panel a
// signed-out computer gets. The menu is opened by a DOM
// contextmenu event, never OS input. Launch through layout-evidence-integration.cjs
// with NEKKO_LAYOUT_SANDBOX=artifact-copy-link-evidence-sandbox.cjs. Never shows
// or focuses a window, never reads host files (readFile is stubbed in the page).
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
// Splice values into executeJavaScript as escaped literals (as monitors-trio-sandbox.cjs does).
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'artifact-link-profile'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { source: process.env.NEKKO_TEST_SOURCE || 'worktree', captures: [], metrics: {}, errors: [] };

const html = `<!doctype html><html><head><style>
body{margin:0;font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0}
nav{display:flex;justify-content:space-between;padding:28px 64px;font-weight:600}
.hero{padding:96px 64px 48px;max-width:900px}.hero h1{font-size:64px;line-height:1.05;margin:0 0 20px}
.hero p{font-size:22px;color:#94a3b8;margin:0 0 32px}.cta{display:inline-block;background:#f97316;color:#111;padding:16px 28px;border-radius:12px;font-weight:700}
.tiers{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;padding:24px 64px}.tier{background:#1e293b;border-radius:18px;padding:28px;font-size:18px}
.tier b{display:block;font-size:40px;margin:12px 0}
</style></head><body><nav><span>Acme Cloud</span><span>Pricing · Docs · Sign in</span></nav>
<section class="hero"><h1>Simple pricing for every team</h1><p>Start free, scale when you need to. No surprises on your bill.</p><span class="cta">Start free trial</span></section>
<section class="tiers"><div class="tier">Starter<b>$0</b>For side projects</div><div class="tier">Team<b>$24</b>Per seat, per month</div><div class="tier">Scale<b>Custom</b>For large orgs</div></section>
<script>document.body.style.background='red'</script></body></html>`;
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="400" viewBox="0 0 960 400"><defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#f97316"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs><rect width="960" height="400" fill="url(#g)"/><text x="60" y="220" font-family="sans-serif" font-size="64" font-weight="700" fill="#fff">Hero render</text></svg>';
const reply = [
  'The pricing page prototype is ready: [Pricing page prototype](C:/demo/prototypes/pricing/index.html).',
  '',
  'The dev server is running, so you can click around the live version at [Pricing on the dev server](http://localhost:5173/pricing).',
  '',
  'I also exported the hero illustration:',
  '',
  '![Hero render](C:/demo/prototypes/pricing/hero.svg)',
].join('\n');
const replyText = reply;

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:|about:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const displays = screen.getAllDisplays();
  const win = new BrowserWindow({ width: 1440, height: 1100, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: Math.min(...displays.map(d => d.bounds.x)) - 1700, y: Math.min(...displays.map(d => d.bounds.y)) - 1200, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = code => win.webContents.executeJavaScript(code, true);
  win.on('focus', () => report.errors.push('Window received focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const capture = async name => {
    if (win.isVisible() || win.isFocused()) report.errors.push(`${name}: window visible or focused`);
    // A hidden window can hand back its last frame; ask for a fresh one first.
    win.webContents.invalidate();
    await wait(400);
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run('!!window.layoutFixture && !!document.querySelector("[data-command-wall]")'); i++) await wait(100);
    await wait(500);
    await run(`(() => {
      const f = window.layoutFixture;
      const files = { 'C:/demo/prototypes/pricing/index.html': ${js(html)}, 'C:/demo/prototypes/pricing/hero.svg': ${js(svg)} };
      // The desktop preload's isolated-preview bridge, stubbed so the Interactive action shows.
      window.nekkoPreview = { open: async () => {} };
      f.bridge.readFile = async p => files[p] != null ? { content: files[p], binary: false, truncated: false } : Promise.reject(new Error('missing'));
      // A folder lists the files above in it, and nothing else (the engine lists a missing folder as empty).
      f.bridge.listDir = async d => Object.keys(files).filter(p => p.slice(0, p.lastIndexOf('/')) === d.replace(/[/]+$/, '')).map(p => ({ name: p.split('/').pop(), path: p, dir: false }));
      // The chat's folder pushes to GitHub, and the PRs it names have a state.
      f.bridge.getGitStatus = async id => ({ workspaceId: id, repo: true, branch: 'main', dirtyCount: 0, ahead: 0, behind: 0, updatedAt: Date.now(), github: { owner: 'nekko-labs', repo: 'nekko-agent' } });
      f.bridge.getPrInfo = async url => { const n = Number(url.split('/').pop()); return { url, owner: 'nekko-labs', repo: 'nekko-agent', number: n, title: n === 2480 ? 'Winter snow' : 'Eight snowflake designs', state: n === 2480 ? 'merged' : 'open', isDraft: false, additions: 1, deletions: 1, changedFiles: 1 }; };
      f.bridge.cloudStatus = async () => ({ signedIn: false, account: null });
      const s = f.records[0];
      const read = false ? [{ id: 'a0', role: 'assistant', content: '', createdAt: Date.now() - 45000, toolCalls: [
        { id: 't1', name: 'Read', input: { file_path: 'C:/demo/nekko-agent/apps/ios/App/Views/RootView.swift' } },
        { id: 't2', name: 'Read', input: { file_path: 'C:/demo/nekko-agent/apps/ios/App/Theme.swift' } },
      ] },
        { id: 'r1', role: 'tool', content: '', createdAt: Date.now() - 44000, toolResult: { toolCallId: 't1', output: 'struct RootView' } },
        { id: 'r2', role: 'tool', content: '', createdAt: Date.now() - 44000, toolResult: { toolCallId: 't2', output: 'enum Theme' } }] : [];
      s.messages = [
        { id: 'u1', role: 'user', content: 'Build a pricing page prototype and start the dev server.', createdAt: Date.now() - 60000 },
        ...read,
        { id: 'a1', role: 'assistant', content: ${js(replyText)}, createdAt: Date.now() - 30000 },
      ];
      f.putCachedSession(s);
      // A hidden window skips git reads (useGitStatus); this one is only hidden from the user.
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      setTimeout(() => document.dispatchEvent(new Event('visibilitychange')), 800);
      f.store.getState().openChatPane(s.id);
      // Room for the chat: no Monitors dock beside it.
      const st = f.store.getState();
      f.store.setState({ settings: { ...st.settings, commandWall: { ...(st.settings.commandWall || {}), dock: { ...((st.settings.commandWall || {}).dock || {}), show: false } } } });
    })()`);
    await wait(500);
    // The Focused wall shows one agent: pick this chat from its list (a DOM click, not OS input).
    report.metrics.picked = await run(`(() => {
      const hit = [...document.querySelectorAll('button,[role="button"],a,[tabindex]')].find(e => e.textContent.includes('Persist quota history') || e.textContent.includes('Persist qu'));
      if (hit) hit.click();
      return hit ? hit.tagName + ' ' + hit.className.slice(0, 80) : null;
    })()`);
    for (let i = 0; i < 50 && !await run('!!document.querySelector(\'[aria-label="Response artifacts"]\')'); i++) await wait(100);
    await wait(3000);
    // Animations and transitions stay paused in a hidden window (the wall's entry, the theme switch); settle them.
    await win.webContents.insertCSS('*,*::before,*::after{animation:none!important;transition:none!important}');
    await wait(300);
    report.metrics.fade = await run(`(() => { const out = []; for (let e = document.querySelector('[aria-label="Response artifacts"]'); e; e = e.parentElement) { const c = getComputedStyle(e); if (c.opacity !== '1' || c.transform !== 'none' || c.filter !== 'none' || c.animationName !== 'none') out.push({ tag: e.tagName, cls: String(e.className).slice(0, 90), opacity: c.opacity, transform: c.transform, filter: c.filter, anim: c.animationName, state: c.animationPlayState }); } return out; })()`);
    // The first frame after the settle can still be the paused animation's; discard one.
    await win.capturePage(undefined, { stayHidden: true });
    await wait(600);
    const card = '[data-render-card]';
    const openMenu = () => run(`(() => { const c = document.querySelector('${card}'); const r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 120, clientY: r.top + 90 })); })()`);
    const press = label => run(`(() => { const b = [...document.querySelectorAll('[role="menuitem"],[data-artifact-menu] button')].find(e => e.textContent.trim().startsWith(${js(label)})); if (b) b.click(); return !!b; })()`);
    await capture('artifact-cards');
    await openMenu();
    await wait(500);
    report.metrics.menu = await run(`[...document.querySelectorAll('[data-artifact-menu] [role="menuitem"]')].map(e => e.textContent)`);
    await capture('artifact-menu');
    await win.webContents.executeJavaScript(`window.__written = []; navigator.clipboard.writeText = async t => { window.__written.push(t); }; 0`, true);
    report.metrics.copied = await press('Copy link');
    await wait(500);
    report.metrics.written = await run('window.__written');
    report.metrics.toast = await run(`[...document.querySelectorAll('[role="status"],[data-toast]')].map(e => e.textContent).join(' | ')`);
    await capture('artifact-link-copied');
    // Signed out, then the Share panel's Free view.
    await openMenu();
    await wait(400);
    report.metrics.pressedShare = await press('Share');
    await wait(500);
    report.metrics.explainer = await run(`(document.querySelector('[data-share-panel]') || {}).textContent || null`);
    await capture('artifact-share-explainer');
    // A Pro account with the Library switch on, against a stand-in for Nekko Cloud that keeps the people list.
    await run(`(() => {
      const b = window.layoutFixture.bridge;
      const known = [{ email: 'ana@acme.example', name: 'Ana Ito', org: 'Acme' }, { email: 'andre@acme.example', name: 'Andre Silva', org: 'Acme' }];
      let people = [], access = 'people';
      window.__cloud = [];
      b.cloudStatus = async () => ({ signedIn: true, account: { email: 'sam@acme.example', plan: 'pro', canSync: true, features: { libraryCloud: true } } });
      b.cloudApi = async (method, path, body) => {
        window.__cloud.push({ method, path: path.replace(/[?].*/, ''), sealed: !!(body && body.blob), leaks: JSON.stringify(body || {}).includes('Simple pricing'), notify: !!(body && body.notify) });
        if (path.startsWith('/v1/shares/suggest')) { const q = decodeURIComponent(path.split('q=')[1] || '').toLowerCase(); return { people: q ? known.filter(k => k.email.startsWith(q) || k.name.toLowerCase().startsWith(q)) : [], orgs: [{ id: 'org-1', name: 'Acme' }] }; }
        if (method === 'POST') return { id: 'AAAAAAAAAAAAAAAAAAAAAA', revision: 1 };
        let emailed = 0;
        if (path.endsWith('/people')) { emailed = body.people.filter(p => !people.some(o => o.email === p.email)).length; people = body.people.map(p => ({ name: (known.find(k => k.email === p.email) || { name: null }).name, openedAt: null, ...p })); }
        if (path.endsWith('/access')) access = body.access;
        return { id: 'AAAAAAAAAAAAAAAAAAAAAA', revision: 1, deletedAt: null, access, linkRole: 'viewer', org: null, people, emailed };
      };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    })()`);
    await wait(400);
    await openMenu();
    await wait(400);
    await press('Share');
    await wait(600);
    await capture('share-people-empty');
    const type = text => run(`(() => { const i = document.querySelector('[data-share-panel] input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${js(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await type('an');
    await wait(600);
    report.metrics.suggested = await run(`[...document.querySelectorAll('[data-share-suggestions] [role="option"]')].map(e => e.textContent)`);
    await capture('share-people-suggestions');
    await run(`document.querySelector('[data-share-suggestions] [role="option"]').click()`);
    await wait(400);
    await capture('share-people-not-sent');
    await run(`document.querySelector('[data-share-send]').click()`);
    await wait(900);
    report.metrics.sharePanel = await run(`(document.querySelector('[data-share-panel]') || {}).textContent || null`);
    await capture('share-people-sent');
    await run(`document.querySelector('[data-share-copy]').click()`);
    await wait(600);
    report.metrics.shareLink = (await run('window.__written.at(-1)')).replace(/#k=.*/, '#k=<key>');
    report.metrics.cloud = await run('window.__cloud');
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.captures.length ? 0 : 1);
});
