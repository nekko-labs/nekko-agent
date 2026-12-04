// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const dir = process.env.NEKKO_EVIDENCE_DIR, profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile); app.setPath('sessionData', profile);
const report = { revision: process.env.NEKKO_EVIDENCE_REVISION, checks: [], errors: [], captures: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((w, p, d) => d(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const win = new BrowserWindow({ width: 1280, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 5000, y: -3000, title: 'Isolated internet recovery evidence', webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('OS focus taken'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const stable = () => run(`(async()=>{await document.fonts.ready;let last='',n=0;for(let i=0;i<180;i++){await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const x=JSON.stringify([document.documentElement.dataset.theme,innerWidth,[...document.querySelectorAll('button,span')].slice(0,80).map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})]);n=x===last?n+1:0;last=x;if(n>=6)return true}throw Error('unstable frames')})()`);
  // One section at a time, cropped to its own box (with a margin).
  const capture = async (name, selector) => {
    await stable();
    const box = await run(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return {x:Math.max(0,Math.floor(r.x-24)),y:Math.max(0,Math.floor(r.y+scrollY-24)),width:Math.ceil(r.width+48),height:Math.ceil(r.height+48)}})()`);
    const image = await win.capturePage(box, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw Error('empty capture');
    const file = path.join(dir, name + '.png'); fs.writeFileSync(file, image.toPNG()); report.captures.push({ file, size: image.getSize() });
  };
  const check = async (name, s) => { try { report.checks.push({ name, passed: !!(await run(s)) }); } catch (e) { report.checks.push({ name, passed: false, error: String(e) }); } };
  try {
    await win.loadFile(path.join(dir, 'index.html')); win.showInactive(); await sleep(800); await stable();
    for (const theme of ['light', 'dark']) {
      await run(`document.documentElement.dataset.theme='${theme}'`); await stable();
      await check(theme + ' settings note says agents get a new message', `document.querySelector('[data-settings-internet-recovery-new-message]').textContent.includes('new request to the provider')`);
      await check(theme + ' OpenCode switch is on', `document.querySelector('[data-agent-app=opencode] [data-agent-local-model] [role=switch]').getAttribute('aria-checked')==='true'`);
      await check(theme + ' Qwen Code switch is off', `document.querySelector('[data-agent-app=qwen-code] [data-agent-local-model] [role=switch]').getAttribute('aria-checked')==='false'`);
      await check(theme + ' a missing app has no switch', `!document.querySelector('[data-agent-app=codex] [data-agent-local-model]')`);
      await check(theme + ' no horizontal overflow', `document.documentElement.scrollWidth<=innerWidth+1`);
      await capture(`settings-note-${theme}`, '[data-evidence=settings]');
      await capture(`agent-apps-local-model-${theme}`, '[data-evidence=agent-apps]');
    }
    report.background = { focused: win.isFocused() };
  } catch (e) {
    report.errors.push(String(e));
  } finally {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ checks: report.checks.length, failed: report.checks.filter((x) => !x.passed), errors: report.errors, captures: report.captures.length }, null, 2));
    win.destroy(); app.exit(report.errors.length || report.checks.some((c) => !c.passed) ? 1 : 0);
  }
});
