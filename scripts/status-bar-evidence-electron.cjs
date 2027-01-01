// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop. (#4959)
const { app, BrowserWindow, session, screen, protocol } = require('electron');
const fs = require('node:fs'), path = require('node:path');
// nekko-mod:// as main/modProtocol.ts registers it, under the policy the engine gives a plugin without the network.
protocol.registerSchemesAsPrivileged([{ scheme: 'nekko-mod', privileges: { standard: true, secure: true } }]);
const PLUGIN = path.join(__dirname, 'status-bar-evidence-plugin');
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; frame-src 'none'";
const dir = process.env.NEKKO_EVIDENCE_DIR, kind = process.env.NEKKO_EVIDENCE_KIND;
const profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile); app.setPath('sessionData', profile);
const report = { kind, revision: process.env.NEKKO_EVIDENCE_REVISION, checks: [], errors: [], captures: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const W = 1280, H = 420;
app.whenReady().then(async () => {
  protocol.handle('nekko-mod', (req) => {
    const rel = new URL(req.url).pathname.slice(1);
    if (!/^status\.(html|js)$/.test(rel)) return new Response('Not found', { status: 404 });
    return new Response(fs.readFileSync(path.join(PLUGIN, rel)), { headers: { 'Content-Type': rel.endsWith('js') ? 'text/javascript' : 'text/html', 'Content-Security-Policy': CSP } });
  });
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:|nekko-mod:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((w, p, d) => d(false));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const win = new BrowserWindow({ width: W, height: H, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 5000, y: -3000, title: 'Isolated status bar evidence', webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('OS focus taken'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const settle = async () => { await run('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))'); await sleep(600); };
  const capture = async (name) => {
    await settle();
    await win.capturePage(undefined, { stayHidden: true, stayAwake: true });
    const image = await win.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw Error('empty capture');
    const file = path.join(dir, name + '.png');
    fs.writeFileSync(file, image.toPNG()); report.captures.push({ file, size: image.getSize() });
  };
  const check = async (name, s) => { try { report.checks.push({ name, passed: !!(await run(s)) }); } catch (e) { report.checks.push({ name, passed: false, error: String(e) }); } };
  try {
    await win.loadFile(path.join(dir, 'index.html')); win.showInactive(); await sleep(800);
    for (const [theme, preset] of [['light', 'x-plum-white'], ['dark', 'x-plum-dark']]) {
      await run(`document.documentElement.dataset.theme='${theme}';document.documentElement.dataset.preset='${preset}'`);
      await run('window.__bar(false)'); await settle();
      await check(`${preset} bar is off`, "!document.querySelector('[data-status-bar]')");
      await capture(`status-bar-before-${preset}`);
      await run('window.__bar(true)'); await settle();
      await check(`${preset} five items`, "document.querySelectorAll('[data-statusbar-item]').length===5");
      await check(`${preset} bar is at the bottom`, "(()=>{const b=document.querySelector('[data-status-bar]').getBoundingClientRect();return Math.abs(b.bottom-innerHeight)<1&&b.height===24})()");
      await capture(`status-bar-after-${preset}`);
      const text = "document.querySelector('[data-statusbar-item=\"com.example.ci:builds\"]')?.textContent";
      await run('window.__plugins(1)'); await settle();
      await check(`${preset} the plugin's text is drawn, its page is not`, `${text}==='3 builds running'&&document.querySelector('[data-statusbar-frame] iframe').getClientRects().length===0`);
      await capture(`status-bar-plugin-${preset}`);
      await run("document.querySelector('[data-statusbar-item=\"com.example.ci:builds\"]').click()"); await settle();
      await check(`${preset} a click reaches the page`, `${text}==='4 builds running'`);
      await run("window.__move('statusbar.end')"); await settle();
      await check(`${preset} it moves to the right`, "document.querySelector('[data-statusbar-slot=\"statusbar.end\"]').lastElementChild.previousElementSibling?.dataset.statusbarItem==='com.example.ci:builds'");
      await run('window.__move(null);window.__plugins(12)'); await settle();
      await check(`${preset} many items leave the official ones whole`, "[...document.querySelectorAll('.statusbar-item:not(.statusbar-item--plugin) .truncate')].every(e=>e.scrollWidth<=e.clientWidth)&&document.documentElement.scrollWidth<=innerWidth");
      await capture(`status-bar-many-${preset}`);
      await run('window.__plugins(0)');
    }
    report.background = { focused: win.isFocused(), bounds: win.getBounds() };
  } catch (e) { report.errors.push(String(e)); }
  finally {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2));
    console.log(kind, JSON.stringify({ checks: report.checks.length, failed: report.checks.filter((x) => !x.passed), errors: report.errors, captures: report.captures.length }, null, 2));
    win.destroy(); app.exit(report.errors.length || report.checks.some((c) => !c.passed) ? 1 : 0);
  }
});
