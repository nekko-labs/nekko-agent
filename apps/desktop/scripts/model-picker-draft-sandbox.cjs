// The chat's model picker with a local server whose base runs with a draft:
// the base's row shows the pairing ("Draft: <name>") and the draft has no row
// of its own (#5238). A connected computer's Model Server beside a local one
// is hidden while this machine runs its own. Hidden isolated Electron window
// that never takes focus; network-free synthetic bridge.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Run through layout-evidence-integration.cjs');
const profile = path.join(out, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 560, height: 640, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, passed) => { report.checks.push({ name, passed: !!passed }); };
  const shot = async (name) => { win.webContents.invalidate(); await sleep(150); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  const rows = 'JSON.stringify([...document.querySelectorAll("[data-model-name]")].map((n) => n.textContent))';
  const detail = 'JSON.stringify([...document.querySelectorAll("[data-model-row] [data-model-name]")].map((n) => ({ name: n.textContent, sub: n.parentElement.querySelector("span:last-child")?.textContent ?? "" })))';
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1200);
    await run(`fixture.open()`);
    await sleep(400);
    const names = JSON.parse(await run(rows));
    check('the base is listed', names.includes('Qwen4-35B-A3B'));
    check('the draft has no row of its own', !names.includes('Qwen4-35B-A3B-DFlash2'));
    const withDetail = JSON.parse(await run(detail));
    const base = withDetail.find((r) => r.name === 'Qwen4-35B-A3B');
    check('the base row shows the draft pairing', !!base && /Draft: Qwen4-35B-A3B-DFlash2/.test(base.sub));
    check('another machine Model Server is hidden while this machine has its own', !JSON.stringify(names).includes('studio-pc') && !(await run('document.body.innerText')).includes('studio-pc'));
    await shot('model-picker-draft-pairing');
  } catch (e) {
    report.errors.push(String(e));
  }
  fs.writeFileSync(path.join(out, 'model-picker-draft-pairing.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.checks.map((c) => `${c.passed ? 'ok' : 'FAIL'} ${c.name}`)), report.errors.length ? report.errors : '');
  app.exit(0);
});