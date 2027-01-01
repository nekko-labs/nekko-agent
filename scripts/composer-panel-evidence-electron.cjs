const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const dir = process.env.NEKKO_EVIDENCE_DIR, kind = process.env.NEKKO_EVIDENCE_KIND;
const profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile); app.setPath('sessionData', profile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { kind, errors: [], captures: [], checks: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 5000, y: -3000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => {
    await sleep(500);
    const image = await win.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw Error('empty capture');
    fs.writeFileSync(path.join(dir, name + '.png'), image.toPNG()); report.captures.push(name);
  };
  try {
    await win.loadFile(path.join(dir, 'index.html')); win.showInactive(); await sleep(1500);
    for (const theme of ['light', 'dark']) {
      await run(`document.documentElement.dataset.theme='${theme}'`);
      await sleep(300);
      await shot(`${kind}-${theme}-idle`);
      await run(`(()=>{const e=document.querySelector('.composer [contenteditable]:not([contenteditable="false"])');e.focus();document.execCommand('insertText',false,'Also add a test for the 30 second cap, and keep the jitter between 0 and 20 percent.')})()`);
      await shot(`${kind}-${theme}-typing`);
      const opened = await run(`(()=>{const b=[...document.querySelectorAll('.composer button[aria-haspopup]')].find(x=>/Opus/.test(x.textContent));if(!b)return false;b.click();return true})()`);
      report.checks.push({ name: theme + ' model menu opened', passed: opened });
      await shot(`${kind}-${theme}-menu`);
      await run(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));document.querySelector('.composer [contenteditable]').focus()`);
      if (kind === 'after') {
        await run(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',code:'Backquote',ctrlKey:true,bubbles:true,cancelable:true}))`);
        report.checks.push({ name: theme + ' hidden by Ctrl+`', passed: await run(`document.querySelector('[data-composer-panel]').dataset.composerPanel==='hidden'`) });
        await shot(`${kind}-${theme}-hidden`);
        await run(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',code:'Backquote',ctrlKey:true,bubbles:true,cancelable:true}))`);
      }
    }
  } catch (e) { report.errors.push(String(e)); }
  finally { fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2)); console.log(kind, JSON.stringify(report)); win.destroy(); app.exit(report.errors.length ? 1 : 0); }
});
