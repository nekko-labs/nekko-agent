// The model Fusion answers the next message with, named in the picker. Run via layout-evidence-integration.cjs with:
// NEKKO_LAYOUT_FIXTURE=fusion-next-fixture.tsx NEKKO_LAYOUT_SANDBOX=fusion-next-sandbox.cjs NEKKO_TEST_LABEL=fusion-next-after
// Baseline: NEKKO_FUSION_NEXT_BEFORE=1, NEKKO_TEST_SOURCE=<main checkout>, NEKKO_TEST_LABEL=fusion-next-before.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
const before = process.env.NEKKO_FUSION_NEXT_BEFORE === '1';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-fusion-next-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.on('window-all-closed', () => {});
const report = { before, checks: [], errors: [] };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function journey(name, width, height) {
  const win = new BrowserWindow({ width, height, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true } });
  const run = (js) => win.webContents.executeJavaScript(js);
  win.webContents.on('console-message', (event) => { if (event.level === 'error') report.errors.push(`${name}: ${event.message}`); });
  const check = async (label, expression) => {
    for (let n = 0; n < 60; n++) { if (await run(`!!(${expression})`)) { report.checks.push(`${name}: ${label}`); return; } await sleep(50); }
    throw Error(`${name}: ${label}\n${await run('document.body.innerText')}`);
  };
  const shot = async (file) => {
    await sleep(400);
    win.webContents.invalidate();
    fs.writeFileSync(path.join(out, `${file}.png`), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
  };
  try {
    await win.loadFile(path.join(out, 'index.html'), { query: before ? { before: '1' } : {} });
    await check('the list is up', `[...document.querySelectorAll('[data-model-name]')].some((n) => n.textContent === 'Claude Haiku 5.5') && document.querySelector('[data-fusion-column]')`);
    const says = (model) => before ? 'true' : `document.querySelector('[data-model-chip-name]').textContent === 'Fusion → ${model}' && [...document.querySelectorAll('[data-fusion-next]')].every((n) => n.closest('[role=option]').textContent.includes('${model}')) && document.querySelector('[data-fusion-next]')`;
    await check('a quick message', says('Haiku 5.5'));
    await shot(`fusion-next-${before ? 'before' : 'after'}-${name}-quick`);
    await run(`window.fusionNext.setDraft('Implement the new provider and refactor the code')`);
    await check('real work', says('Sonnet 5.6'));
    await shot(`fusion-next-${before ? 'before' : 'after'}-${name}-work`);
    if (win.isVisible() || win.isFocused()) throw Error('Fixture escaped hidden mode');
  } finally { win.destroy(); }
}

app.whenReady().then(async () => {
  await journey('wide', 1100, 620);
  await journey('phone', 390, 760);
  if (report.errors.length) throw Error(report.errors.join('\n'));
}).then(() => 0, (error) => { report.errors.push(String(error)); console.error(error); return 1; }).then((code) => {
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  fs.rmSync(profile, { recursive: true, force: true });
  app.exit(code);
});
