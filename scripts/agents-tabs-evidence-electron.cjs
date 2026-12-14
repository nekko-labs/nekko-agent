// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop. (#4957)
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const dir = process.env.NEKKO_EVIDENCE_DIR, profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile); app.setPath('sessionData', profile);
const report = { checks: [], errors: [], captures: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((w, p, d) => d(false));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const win = new BrowserWindow({ width: 1280, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 5000, y: -3000, title: 'Isolated agents tabs evidence', webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('OS focus taken'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message + " @" + e.lineNumber); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const settle = async () => { await sleep(900); await run('document.fonts.ready.then(()=>true)'); await sleep(300); };
  const capture = async (name) => {
    await settle();
    const image = await win.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw Error('empty capture');
    const file = path.join(dir, name + '.png'); fs.writeFileSync(file, image.toPNG()); report.captures.push(file);
  };
  const check = async (name, s) => { try { report.checks.push({ name, passed: !!(await run(s)) }); } catch (e) { report.checks.push({ name, passed: false, error: String(e) }); } };
  const tabs = "[...document.querySelectorAll('[data-chat-tab]')].map(t=>t.dataset.chatTab).join(',')";
  const active = "document.querySelector('[role=tab][aria-selected=true]')?.closest('[data-chat-tab]')?.dataset.chatTab";
  const key = (k, extra = '') => run(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'${k}',bubbles:true,cancelable:true${extra}}))`);
  try {
    await win.loadFile(path.join(dir, 'index.html')); win.showInactive(); await sleep(1500);
    for (const theme of ['light', 'dark']) {
      await run(`document.documentElement.dataset.theme='${theme}'`);
      await run("window.__view('board')"); await settle();
      await check(theme + ' board: no tab strip', "!document.querySelector('[data-chat-tabs]')");
      await capture(`board-${theme}`);
      await run("window.__view('tabs')"); await settle();
      await check(theme + ' tabs: three tabs, first active', `${tabs}==='s1,s2,s3'&&${active}==='s1'`);
      await check(theme + ' tabs: status glyphs working, needs you, done', "(()=>{const l=[...document.querySelectorAll('[data-chat-tab] [role=img]')].map(e=>e.getAttribute('aria-label'));return l.join('|')==='Working|Needs your input|Done'})()");
      await capture(`tabs-${theme}`);
    }
    await run("document.documentElement.dataset.theme='light'");
    await key('2', ',metaKey:true'); await settle();
    await check('Cmd+2 shows the second tab', `${active}==='s2'`);
    await capture('tabs-light-second');
    await key('1', ',metaKey:true'); await settle();
    await check('Cmd+1 shows the first tab', `${active}==='s1'`);
    await run("document.querySelector('[data-chat-tab=\"s3\"] [role=tab]').click()"); await settle();
    await check('a click shows that tab', `${active}==='s3'`);
    await run(`(()=>{const a=document.querySelector('[data-chat-tab="s1"]'),b=document.querySelector('[data-chat-tab="s3"]');const dt=new DataTransfer();a.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));b.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt}));b.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`); await settle();
    await check('dragging the first tab onto the third reorders', `${tabs}==='s2,s3,s1'`);
    await run("document.querySelector('[aria-label=\"Close add-metrics\"]').click()"); await settle();
    await check('x closes a tab, the others stay', `${tabs}==='s3,s1'`);
    await run("window.__view('board')"); await settle();
    await check('back on the board, the chats are the same windows', "document.querySelectorAll('[data-chat-tab]').length===0&&document.body.innerText.includes('back-off-failed-requests')&&document.body.innerText.includes('fix-flaky-test')");
    report.background = { focused: win.isFocused(), bounds: win.getBounds() };
  } catch (e) {
    report.errors.push(String(e)); try { await capture('failure-debug'); } catch {}
  } finally {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ checks: report.checks.length, failed: report.checks.filter((x) => !x.passed), errors: report.errors.slice(0, 5), captures: report.captures.length }, null, 2));
    win.destroy(); app.exit(report.errors.length || report.checks.some((c) => !c.passed) ? 1 : 0);
  }
});
