// Hidden renderer evidence and download checks, with synthetic files only.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const writeGif = require('./evidence-gif.cjs');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const baseline = process.env.NEKKO_ARTIFACT_DOWNLOAD_BASELINE === '1';
const report = { captures: [], metrics: {}, errors: [], downloads: [] };
app.whenReady().then(async () => {
  const ses = session.fromPartition('artifact-download-fixture');
  ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:|about:)/.test(d.url) }));
  ses.setPermissionRequestHandler((_w, _p, done) => done(false));
  ses.on('will-download', (_e, item) => {
    const name = item.getFilename();
    const dest = path.join(out, 'download-' + report.downloads.length + '-' + path.basename(name));
    item.setSavePath(dest);
    const entry = { name };
    report.downloads.push(entry);
    item.once('done', (_e, state) => { entry.state = state; if (state === 'completed') entry.bytes = fs.readFileSync(dest).toString('base64'); });
  });
  const displays = screen.getAllDisplays();
  const win = new BrowserWindow({ width: 1010, height: 950, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    x: Math.min(...displays.map(d => d.bounds.x)) - 1700, y: Math.min(...displays.map(d => d.bounds.y)) - 1200,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = code => win.webContents.executeJavaScript(code, true);
  win.on('focus', () => report.errors.push('Window received focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run('!!document.querySelector("#local iframe") && !!document.querySelector("#remote iframe")'); i++) await wait(100);
    assert.ok(await run('!!document.querySelector("#local iframe") && !!document.querySelector("#remote iframe")'));
    for (const [name, width] of [['wide', 1010], ['narrow', 290], ['narrow-local', 290]]) {
      win.setContentSize(width, 950);
      if (name === 'narrow-local') await run("document.querySelector('#local').scrollIntoView()");
      else await run('scrollTo(0, 0)');
      await wait(500);
      report.metrics[name] = await run(`(() => [...document.querySelectorAll('#remote .artifact-card, #local .artifact-card')].map(c => {
        const b = c.getBoundingClientRect();
        const actions = [...c.querySelectorAll('button')].filter(e => !e.querySelector('iframe,pre,img'));
        const label = c.querySelector('[data-artifact-footer] > span:first-child [title]:nth-child(2)');
        return { width: b.width, label: label?.outerHTML, actions: actions.map(e => {
          const a = e.getBoundingClientRect();
          return { label: e.getAttribute('aria-label') ?? e.textContent, width: a.width, left: a.left - b.left, right: b.right - a.right };
        }) };
      }))()`);
      assert.ok(!win.isVisible() && !win.isFocused());
      const nameOnDisk = '5659-' + (baseline ? 'before-' : 'after-') + name + '.png';
      fs.writeFileSync(path.join(out, nameOnDisk), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
      report.captures.push(nameOnDisk);
    }
    if (!baseline) {
      for (const cards of Object.values(report.metrics)) {
        assert.equal(cards.length, 5);
        for (const card of cards) {
          assert.ok(card.label?.includes('title='));
          assert.ok(card.actions.every(a => a.width >= 28 && a.left >= 7 && a.right >= 7), JSON.stringify(card));
        }
      }
      assert.equal(await run("document.querySelectorAll('#sandbox [data-artifact-download]').length"), 0);
      assert.equal(await run("window.fixture.calls.filter(c => c.at(-1)?.copy).length"), 0);
      win.setContentSize(1010, 950);
      await run('scrollTo(0, 0)');
      await wait(300);
      const target = await run("(() => { const r = document.querySelector('#remote [data-artifact-download]').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()");
      const crop = { x: target.x - 126, y: target.y - 44, width: 155, height: 75 };
      const frames = [(await win.capturePage(crop, { stayHidden: true })).toPNG()];
      win.webContents.sendInputEvent({ type: 'mouseMove', ...target });
      for (let i = 0; i < 35; i++) {
        await wait(50);
        frames.push((await win.capturePage(crop, { stayHidden: true })).toPNG());
      }
      const gif = '5659-download-hover.gif';
      writeGif(path.join(out, gif), frames, [30, ...frames.slice(1, -1).map(() => 7), 55]);
      report.captures.push(gif);
      await run("document.querySelector('#remote [data-open-card]').focus()");
      const debuggerClient = win.webContents.debugger;
      debuggerClient.attach('1.3');
      const key = async (key, code, windowsVirtualKeyCode) => {
        const text = key === 'Enter' ? '\r' : undefined;
        await debuggerClient.sendCommand('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode, text });
        await debuggerClient.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
      };
      await key('Tab', 'Tab', 9);
      assert.equal(await run("document.activeElement.matches('#remote [data-artifact-download]')"), true);
      await key('Enter', 'Enter', 13);
      debuggerClient.detach();
      await run("document.querySelectorAll('#local [data-artifact-download]')[1].click()");
      for (let i = 0; i < 80 && (report.downloads.length < 2 || report.downloads.some(d => !d.state)); i++) await wait(100);
      const fixture = await run('window.fixture');
      assert.deepEqual(report.downloads.map(d => d.name).sort(), [fixture.remote, fixture.pdf].map(p => p.split('/').at(-1)).sort());
      assert.ok(report.downloads.every(d => d.state === 'completed' && d.bytes === fixture.bytes));
      assert.equal(await run("[...document.querySelectorAll('[role=status]')].filter(e => e.textContent === 'Download started').length"), 2);
      await run("document.querySelectorAll('#remote [data-artifact-download]')[1].click()");
      await wait(200);
      assert.equal(report.downloads.length, 2);
      const calls = await run('window.fixture.calls');
      assert.deepEqual(calls.filter(c => c.at(-1)?.copy), [
        ['scoped', { sessionId: '@observatory:chat' }, fixture.remote, { copy: true }],
        ['local', fixture.pdf, { copy: true }],
        ['scoped', { sessionId: '@observatory:chat' }, fixture.remotePage, { copy: true }],
      ]);
      assert.equal(calls.filter(c => c[0] === 'toast' && c[1] === 'error').length, 1);
      assert.ok(!calls.some(c => ['open', 'library'].includes(c[0])));
      await run("document.querySelector('#remote [data-open-card]').click(); document.querySelector('#local [data-open-in-library]').click()");
      assert.deepEqual(await run("window.fixture.calls.filter(c => c[0] === 'open')"), [['open', fixture.remote, '@observatory:chat']]);
      assert.equal(await run("window.fixture.calls.filter(c => c[0] === 'library').at(-1)[2]"), 'local-chat');
    }
    report.calls = await run('window.fixture.calls');
    report.window = { bounds: win.getBounds(), visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable() };
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
