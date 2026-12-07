// Hidden, non-focusable, off-screen window with its own profile and no network.
// Launched by chat-search-integration.cjs with NEKKO_FIXTURE=monitors-computer-switch-fixture.tsx.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT, base = !!process.env.NEKKO_TEST_REVISION;
if (!out) throw Error('Launch through chat-search-integration.cjs');
const tag = base ? 'before' : 'after';
app.setPath('userData', path.join(out, 'profile')); app.setPath('sessionData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const win = new BrowserWindow({ width: 760, height: 560, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 4000, y: -3000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { tag, checks: {}, captures: [], errors: [] };
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(String(e.message).slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name, area) => {
    win.webContents.invalidate();
    const f = path.join(out, `${name}-${tag}.png`);
    fs.writeFileSync(f, (await win.capturePage(area, { stayHidden: true })).toPNG());
    report.captures.push(f);
  };
  // Every control in the toolbar, and whether it ends inside the dock.
  const overflow = () => run(`(()=>{const d=document.querySelector('.monitors-dock').getBoundingClientRect();return [...document.querySelectorAll('.monitors-dock__toolbar > *')].filter(e=>e.getBoundingClientRect().width>1).map(e=>({el:e.className||e.tagName,right:Math.round(e.getBoundingClientRect().right),dockRight:Math.round(d.right),clipped:e.getBoundingClientRect().right>d.right+0.5}))})()`);
  try {
    for (const theme of ['dark', 'light']) {
      await win.loadFile(path.join(out, 'index.html')); win.showInactive();
      await run(`document.documentElement.dataset.theme='${theme}'`);
      await sleep(1200);
      if (!(await run(`!!document.querySelector('.monitors-dock')`))) throw Error(`no dock rendered: ${await run(`document.getElementById('root').innerHTML.slice(0, 400)`)}`);
      report.checks[`toolbar-${theme}`] = await overflow();
      const r = await run(`(()=>{const b=document.querySelector('.monitors-dock').getBoundingClientRect();return {x:Math.floor(b.left)-4,y:Math.floor(b.top)-4,width:Math.ceil(b.width)+8,height:110}})()`);
      await shot(`dock-${theme}`, r);
      // Hover the connected computer: a dispatched DOM event, never OS input.
      const hovered = await run(`(()=>{const b=document.querySelector('[data-computer-option="studio"]');if(!b)return false;b.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));return true})()`);
      if (hovered) {
        await sleep(900);
        report.checks[`tip-${theme}`] = await run(`document.querySelector('[role="tooltip"]')?.textContent ?? null`);
        await shot(`dock-tooltip-${theme}`, { ...r, height: 150 });
      }
    }
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  finally {
    fs.writeFileSync(path.join(out, 'status.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    win.destroy(); app.exit(report.captures.length ? 0 : 1);
  }
});
