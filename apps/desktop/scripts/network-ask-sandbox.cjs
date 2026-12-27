// Synthetic evidence for the window that explains the system's network question.
// Launched through network-ask-integration.cjs. Hidden, non-focusable, off-screen; clicks are DOM events.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through network-ask-integration.cjs');
const dir = path.join(out, 'after');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
app.setPath('userData', path.join(dir, 'profile'));
app.setPath('sessionData', path.join(dir, 'profile'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.on('window-all-closed', () => {});

const TWO = ['local-relay', 'network-visibility'];
const MAC = ['network-visibility', 'runner-router'];
const SERVICE = ['network-visibility', 'api-server-lan', 'model-server-lan'];

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(request.url) }));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const report = { checks: [], errors: [] };
  const check = (name, ok) => report.checks.push({ name, passed: !!ok });
  let win;
  try {
    for (const width of [900, 400]) {
      if (win) win.destroy();
      win = new BrowserWindow({
        width, height: 640, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 3000, y: -2000,
        title: 'Synthetic network access verification', webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
      });
      win.on('focus', () => report.errors.push('Fixture took focus'));
      win.webContents.on('console-message', (e) => { if (e.level === 'error' && !/ERR_BLOCKED|net::/.test(e.message)) report.errors.push('console: ' + e.message); });
      await win.loadFile(path.join(out, 'index.html'));
      win.showInactive();
      await sleep(900);
      const run = (source) => win.webContents.executeJavaScript(source, true);
      for (const theme of ['light', 'dark']) {
        await run(`document.documentElement.dataset.theme='${theme}'`);
        for (const [name, ids, open] of [['two', TWO, true], ['service', SERVICE, true], ['rows', TWO, false], ['mac', MAC, true]]) {
          await run(`integration.show(${JSON.stringify(ids)}, ${open}, ${name === 'mac'})`);
          await sleep(350);
          const at = `(${name}, ${theme}, ${width})`;
          if (open) {
            const box = await run(`(() => { const b = document.querySelector('[role=dialog]').getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, focus: document.activeElement.textContent, text: document.querySelector('[role=dialog]').textContent }; })()`);
            check(`fits the window ${at}`, box.l >= 0 && box.t >= 0 && box.r <= width && box.b <= 640);
            check(`Continue has focus ${at}`, box.focus === 'Continue');
            check(`says how many times Windows asks ${at}`, box.text.includes(name === 'two' ? 'asks twice' : 'asks once'));
          } else {
            check(`both rows say they wait ${at}`, (await run(`document.querySelectorAll('[data-network-ask-note]').length`)) === 2);
          }
          check(`no horizontal overflow ${at}`, !(await run('document.documentElement.scrollWidth > innerWidth')));
          win.webContents.invalidate();
          await sleep(150);
          fs.writeFileSync(path.join(dir, `${name}-${theme}-${width}.png`), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
        }
      }
      await run(`integration.show(${JSON.stringify(TWO)}, true)`);
      await sleep(300);
      await run(`[...document.querySelectorAll('[role=dialog] button')].forEach((b) => b.click())`);
      check(`Not now answers no and Continue yes (${width})`, JSON.stringify(await run('integration.answers')) === '[false,true]');
    }
    report.success = !report.errors.length && report.checks.every((c) => c.passed);
  } catch (error) {
    report.errors.push(String((error && error.stack) || error)); report.success = false;
  } finally {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ dir, success: report.success, failed: report.checks.filter((c) => !c.passed).map((c) => c.name), total: report.checks.length, errors: report.errors.slice(0, 6) }, null, 2));
    win?.destroy(); app.exit(report.success ? 0 : 1);
  }
});
