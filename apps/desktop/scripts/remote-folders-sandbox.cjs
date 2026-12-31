// A chat on another computer: its Folders picker lists that computer's folders and adds by path (#5897).
// NEKKO_LAYOUT_FIXTURE=remote-folders-fixture.tsx NEKKO_LAYOUT_SANDBOX=remote-folders-sandbox.cjs NEKKO_TEST_LABEL=after node apps/desktop/scripts/layout-evidence-integration.cjs
// Hidden, off-screen, non-focusable, isolated profile. NEKKO_TEST_LABEL=before records the base revision's menu only.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Run through layout-evidence-integration.cjs');
const before = process.env.NEKKO_TEST_LABEL === 'before';
const profile = path.join(out, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 520, height: 520, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, paintWhenInitiallyHidden: true } });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { win.setContentSize(521, 520); await sleep(120); win.setContentSize(520, 520); win.webContents.invalidate(); await sleep(350); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  const report = { checks: [], errors: [] };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1200);
    await run('document.querySelector(".composer-folders button").click()');
    await sleep(400);
    await shot('menu');
    report.menuText = await run('document.body.innerText');
    if (!before) {
      await run('[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Add folder")).click()');
      await sleep(300);
      await shot('add-by-path');
      await run('(() => { const i = document.querySelector("[data-remote-folder-path]"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, "/srv/code/docs"); i.dispatchEvent(new Event("input", { bubbles: true })); })()');
      await sleep(100);
      await run('document.querySelector("form button[type=submit]").click()');
      await sleep(400);
      // Its repositories are listed and cloned over there.
      await run('[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Add repository")).click()');
      await sleep(400);
      await shot('repositories');
      await run('document.querySelector("[role=option]").click()');
      await sleep(400);
      report.calls = await run('window.integration.calls');
    }
  } catch (e) { report.errors.push(String(e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
