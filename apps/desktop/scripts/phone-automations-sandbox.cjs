// Evidence for #5832: the owner's yes for a phone changing automations, in
// Settings → Remote access → What phones can do. Synthetic: no host, profile,
// relay or web. Run through tailnet-default-integration.cjs:
//   NEKKO_SANDBOX=phone-automations-sandbox.cjs node apps/desktop/scripts/tailnet-default-integration.cjs
// NEKKO_TEST_REVISION=<rev> captures "before". Hidden, non-focusable, off-screen window; clicks are DOM events.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through tailnet-default-integration.cjs');
const base = !!process.env.NEKKO_TEST_REVISION;
const dir = path.join(out, base ? 'automations-before' : 'automations-after');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
app.setPath('userData', path.join(dir, 'profile'));
app.setPath('sessionData', path.join(dir, 'profile'));
// A value as source text for executeJavaScript, with what could end a script escaped.
const literal = (value) => JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const report = { checks: [], errors: [] };
  const check = (name, ok) => report.checks.push({ name, passed: !!ok });
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  let win;
  try {
    for (const width of [900, 420]) {
      win?.destroy();
      win = new BrowserWindow({
        width, height: 1500, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 3000, y: -4000,
        webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
      });
      win.on('focus', () => report.errors.push('Fixture took focus'));
      win.webContents.on('console-message', (e) => { if (e.level === 'error' && !/ERR_BLOCKED|net::/.test(e.message)) report.errors.push('console: ' + e.message); });
      await win.loadFile(path.join(out, 'index.html'));
      win.showInactive();
      const run = (source) => win.webContents.executeJavaScript(source, true);
      const shot = async (name, rect) => {
        await sleep(400);
        win.webContents.invalidate();
        await sleep(150);
        fs.writeFileSync(path.join(dir, name + '.png'), (await win.capturePage(rect, { stayHidden: true, stayAwake: false })).toPNG());
      };
      const area = (selector, pad) => run(`(() => { const r = document.querySelector(${literal(selector)}).getBoundingClientRect(); return { x: Math.max(0, Math.floor(r.x - ${pad})), y: Math.max(0, Math.floor(r.y - ${pad})), width: Math.ceil(Math.min(innerWidth, r.width + ${pad * 2})), height: Math.ceil(r.height + ${pad * 2}) }; })()`);
      const click = (label) => run(`(() => { const b = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent.trim()) === ${literal(label)}); if (!b) return false; b.click(); return true; })()`);
      for (const theme of ['light', 'dark']) {
        await run(`document.documentElement.dataset.theme='${theme}'; integration.show('phone-automations')`);
        await sleep(900);
        const card = '[data-shot="phone-access"]';
        await run(`document.querySelector('${card}').scrollIntoView({ block: 'center' }); [...document.querySelectorAll('${card} li button[aria-expanded]')][0].click()`);
        await sleep(400);
        await shot(`settings-${theme}-${width}`, await area(card, 16));
        check(`no horizontal overflow (${theme}, ${width})`, !(await run('document.documentElement.scrollWidth > innerWidth')));
        if (base) continue;
        const text = () => run(`document.querySelector('${card}').textContent`);
        check(`says who allowed it and when (${theme}, ${width})`, (await text()).includes('Allowed by sam, 3 hrs ago.'));
        check(`lists the phone of the account (${theme}, ${width})`, (await text()).includes('Pixel'));
        await click('Let iPad change automations');
        await sleep(400);
        check(`Not now has the focus, so Enter is never a yes (${theme}, ${width})`, (await run('document.activeElement?.textContent')) === 'Not now');
        await shot(`question-${theme}-${width}`, await area('[role="dialog"]', 24));
        await click('Allow this phone');
        await sleep(500);
        await click('Stop iPhone changing automations');
        await sleep(500);
        const calls = JSON.stringify(await run('[...integration.calls]'));
        check(`Allow and Take back reach the engine (${theme}, ${width})`, calls === '["remote:allowAutomations d2","remote:stopAutomations d1"]');
        check(`and the rows follow (${theme}, ${width})`, /iPhone.*Can’t change automations\..*iPad.*Allowed by sam, just now/s.test(await text()));
      }
    }
    report.success = !report.errors.length && report.checks.every((c) => c.passed);
  } catch (error) {
    report.errors.push(String((error && error.stack) || error)); report.success = false;
  } finally {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ dir, success: report.success, failed: report.checks.filter((c) => !c.passed).map((c) => c.name), passed: report.checks.filter((c) => c.passed).length, errors: report.errors.slice(0, 5) }, null, 2));
    win?.destroy(); app.exit(report.success ? 0 : 1);
  }
});
