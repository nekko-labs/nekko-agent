// Run via layout-evidence-integration.cjs with claude-usage-fixture.tsx.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const out = process.env.NEKKO_INTEGRATION_OUT;
const before = process.env.NEKKO_CLAUDE_USAGE_BASE === '1';
app.setPath('userData', path.join(out, 'profile'));
app.disableHardwareAcceleration();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_win, _permission, done) => done(false));
  const win = new BrowserWindow({ show: false, focusable: false, x: -10000, y: -10000, width: Number(process.env.NEKKO_CLAUDE_WIDTH ?? 1080), height: 720, useContentSize: true, skipTaskbar: true, title: 'Claude usage isolated evidence', webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.on('console-message', e => { if (e.level === 'error') console.error(e.message); });
  const run = code => win.webContents.executeJavaScript(code);
  const wait = async code => {
    for (let i = 0; i < 40; i++) { if (await run(code)) return; await sleep(50); }
    assert.fail(`Timed out: ${code}\n${await run('document.body.innerText')}`);
  };
  const inspect = `document.querySelector('.monitors-dock__utilization')?.innerText`;
  const frame = async name => {
    win.webContents.invalidate();
    fs.writeFileSync(path.join(out, `${name}.png`), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
  };
  const shot = async name => {
    for (let i = 0; i < 2; i++) { win.webContents.invalidate(); await sleep(450); await win.capturePage(undefined, { stayHidden: true }); }
    await frame(name);
  };
  const marks = path.join(out, 'providers');
  fs.mkdirSync(marks, { recursive: true });
  fs.copyFileSync(path.join(__dirname, '../src/renderer/public/providers/anthropic.svg'), path.join(marks, 'anthropic.svg'));
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await wait(`${inspect}?.includes('62% used')`);
    await run(`document.querySelectorAll('[data-account-row] [aria-expanded]').forEach(b => b.click())`);
    await sleep(250);
    assert.equal(await run(`document.querySelectorAll('[data-account-details]').length`), before ? 1 : 2);
    const text = await run(inspect);
    if (!before) {
      assert.match(text, /Studio · Team/);
      assert.match(text, /Personal · Max/);
      assert.match(text, /No usage reported yet/);
      assert.doesNotMatch(text, /Last reported/);
    }
    await shot('compare');
    if (!before) {
      await run(`quotaFixture.startDelayed(); document.querySelector('[aria-label="Refresh provider quota"]').click()`);
      await wait('quotaFixture.hasPending()');
      await frame('timing-00');
      await run(`quotaFixture.report('team', 76); quotaFixture.report('personal', 31)`);
      for (let i = 1; i <= 20; i++) { await frame(`timing-${String(i).padStart(2, '0')}`); await sleep(90); }
      await wait(`${inspect}?.includes('76% used') && ${inspect}?.includes('31% used')`);
      await run('quotaFixture.release()');
      await sleep(200);
      assert.match(await run(inspect), /76% used/);
      assert.match(await run(inspect), /31% used/);
      await shot('live');
    }
    assert.equal(win.isVisible(), false);
    assert.equal(win.isFocused(), false);
    console.log(`Verified ${before ? 'base' : 'head'} at ${win.getContentSize().join('x')}`);
    win.destroy();
    app.exit(0);
  } catch (err) { console.error(err); win.destroy(); app.exit(1); }
});
