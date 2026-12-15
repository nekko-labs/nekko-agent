// Captures live-status-icon-fixture.tsx and measures whether the live status
// icon sits in the same gutter column as the thinking step's icon.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use live-status-icon-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ title: 'Live status icon fixture', width: 720, height: 220, useContentSize: true, show: false, focusable: false, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [] };
  win.on('show', () => report.errors.push('Window shown'));
  win.on('focus', () => report.errors.push('Window focused'));
  const run = code => win.webContents.executeJavaScript(code, true);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await win.webContents.insertCSS('.fade-in, .reply-activity-icon * { animation: none !important; opacity: 1 !important; }');
    await sleep(500);
    report.measure = JSON.parse(await run(`(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left * 10) / 10, cx: Math.round((r.left + r.width / 2) * 10) / 10 }; };
      const step = box(document.querySelector('.msg-voice-icon'));
      const live = box(document.querySelector('[data-reply-tint] svg'));
      const stepText = Math.round(document.querySelector('.msg-ai').getBoundingClientRect().left);
      const liveText = Math.round(document.querySelector('.live-activity-label').getBoundingClientRect().left);
      const row = document.querySelector('[data-reply-live]');
      const px = (sel) => [...document.querySelectorAll(sel)].map((el) => parseFloat(getComputedStyle(el).fontSize));
      const sizes = { notes: px('.msg-ai .msg-voice-icon + div, .msg-ai code'), steps: px('[data-activity-group]'), live: px('.live-activity-label') };
      const mid = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
      const iconOffsets = [...document.querySelectorAll('.msg-voice-icon')].map((el) => Math.round((mid(el) - mid(el.nextElementSibling)) * 10) / 10);
      return JSON.stringify({ sizes, iconOffsets, step, live, stepText, liveText, rowPaddingTop: getComputedStyle(row).paddingTop });
    })()`));
    const file = path.join(out, 'live-status-icon.png');
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(file);
    report.background = { visible: win.isVisible(), focused: win.isFocused() };
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
  win.destroy(); app.exit(report.errors.length ? 1 : 0);
});
