// A design of an offline computer's chat, opened from its Nekko Cloud copy. Synthetic records only, hidden window.
// NEKKO_FIXTURE=synced-copy-fixture.tsx NEKKO_SANDBOX=synced-copy-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
// Add NEKKO_TEST_REVISION=<base> for the before captures.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const before = !!process.env.NEKKO_TEST_REVISION;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-synced-copy-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the OS clears it */ } });

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|about:)/.test(d.url) }));
  const win = new BrowserWindow({ width: 1290, height: 890, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  await win.loadFile(path.join(out, 'index.html'));
  const run = (script) => win.webContents.executeJavaScript(script);
  const look = () => run(`(() => { const f = (id) => document.querySelector('[data-frame="' + id + '"]'); return {
    paneShowsDesign: !!f('pane').querySelector('iframe'), paneSaysWhere: f('pane').querySelector('[data-synced-copy]')?.textContent ?? null,
    missing: f('missing').textContent, cardShowsDesign: !!f('card').querySelector('iframe') }; })()`);
  let seen;
  for (let i = 0; i < 40; i++) { await sleep(100); seen = await look(); if (before ? /unavailable/.test(seen.missing) : seen.paneShowsDesign && seen.cardShowsDesign && /offline/.test(seen.missing)) break; }
  await sleep(500);
  // The first frame of a hidden window can lag one step.
  for (let i = 0; i < 2; i++) { win.webContents.invalidate(); await sleep(150); fs.writeFileSync(path.join(out, `synced-copy-${before ? 'before' : 'after'}.png`), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); }
  console.log(JSON.stringify(seen));
  const ok = before || (seen.paneShowsDesign && seen.cardShowsDesign && /Laptop/.test(seen.paneSaysWhere ?? '') && /Laptop is offline/.test(seen.missing));
  app.exit(ok ? 0 : 1);
}).catch((e) => { console.error(e); app.exit(1); });
