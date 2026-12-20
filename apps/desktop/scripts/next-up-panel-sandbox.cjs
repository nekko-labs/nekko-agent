// Next up panel and Panels toggles evidence, with synthetic data only.
// NEKKO_FIXTURE=next-up-panel-fixture.tsx NEKKO_SANDBOX=next-up-panel-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
// NEKKO_FIXTURE=next-up-toolbar-fixture.tsx (add NEKKO_TEST_REVISION=<base> for "before") captures the toolbar alone.
// Hidden, off-screen, non-focusable window, isolated profile, network blocked.
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const writeGif = require('./evidence-gif.cjs');
const source = process.env.NEKKO_INTEGRATION_OUT;
assert(source, 'Launch through chat-search-integration.cjs');
const baseline = process.env.NEKKO_TEST_REVISION;
const phase = baseline ? 'before' : 'after';
const revision = execFileSync('git', ['rev-parse', '--verify', `${baseline || 'HEAD'}^{commit}`], { encoding: 'utf8', windowsHide: true }).trim();
const out = path.join(source, `${phase}-${revision.slice(0, 9)}`);
fs.mkdirSync(out, { recursive: true });
const toolbarOnly = /toolbar/.test(process.env.NEKKO_FIXTURE || '');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-next-up-evidence-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = { phase, revision, captures: [], checks: {}, errors: [] };
const W = 1280, H = 780;

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const displays = screen.getAllDisplays().map(d => d.bounds);
  const x = Math.min(...displays.map(b => b.x)) - 2400, y = Math.min(...displays.map(b => b.y)) - 1800;
  const win = new BrowserWindow({ x, y, width: W, height: H, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('show', () => report.errors.push('Window showed'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = script => win.webContents.executeJavaScript(script, true);
  const frame = async (rect) => {
    assert(!win.isVisible() && !win.isFocused());
    await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    win.webContents.invalidate();
    await win.capturePage(rect, { stayHidden: true });
    win.webContents.invalidate();
    return (await win.capturePage(rect, { stayHidden: true })).toPNG();
  };
  const save = async (name, rect) => {
    const file = path.join(out, `${name}-${phase}.png`);
    fs.writeFileSync(file, await frame(rect));
    report.captures.push(file);
  };
  const load = async (scene) => {
    await win.loadURL('about:blank');
    await win.loadFile(path.join(source, 'index.html'));
    await run(`localStorage.setItem('fixture.scene', ${js(JSON.stringify(scene))})`);
    await win.loadFile(path.join(source, 'index.html'));
    for (let i = 0; i < 60 && !await run('!!document.querySelector("[data-wall-toolbar]")'); i++) await sleep(100);
    await sleep(700);
  };
  const click = (selector) => run(`(() => { const el = document.querySelector(${js(selector)}); if (!el) return false; el.click(); return true; })()`);
  try {
    if (toolbarOnly) {
      await load({ monitors: false });
      await save('toolbar-monitors-hidden');
      await save('toolbar-monitors-hidden-top', { x: 0, y: 0, width: W, height: 120 });
      await load({ monitors: true });
      await save('toolbar-monitors-shown');
      report.checks.toggles = await run('!!document.querySelector("[data-wall-panel-toggles]")');
    } else {
      await load({ monitors: false, nextUp: { show: true, side: 'right', tab: 'brief' } });
      await sleep(400);
      await save('brief-right');
      report.checks.brief = await run('!!document.querySelector("[data-next-up-brief]")');
      // A count in the brief shifts to its section in Next up.
      report.checks.pillClicked = await run(`(() => { const b = [...document.querySelectorAll('.next-up__pill')].find(p => /waiting on you/.test(p.textContent)); if (!b) return false; b.click(); return true; })()`);
      await sleep(120);
      await save('next-up-tab-flash');
      report.checks.nextTab = await run('document.querySelector("[data-next-up-tab=next]")?.getAttribute("aria-selected") === "true"');
      await sleep(1600);
      await save('next-up-tab');
      await click('[data-next-up-tab=todos]'); await sleep(400);
      await save('todos-tab');
      // Where the revision has them: a to-do's due day, reminder, repeat and steps.
      if (await click('[data-next-up-item="t2"] .next-up__item-main')) {
        await sleep(300);
        await save('todos-details');
        report.checks.details = await run('!!document.querySelector(".next-up__todo-details input[type=datetime-local]")');
        report.checks.nested = await run('getComputedStyle(document.querySelector("[data-next-up-item=t1b]").parentElement).paddingLeft');
      }
      await click('[data-next-up-tab=notes]'); await sleep(400);
      await save('notes-tab');
      await click('[aria-label="Sources and position"]'); await sleep(400);
      await save('sources-menu');
      report.checks.menu = await run(`(() => { const m = document.querySelector("[data-next-up-menu]"); if (!m) return "none"; const r = m.getBoundingClientRect(); return [r.x, r.y, r.width, r.height, getComputedStyle(m).opacity, getComputedStyle(m).display].join(","); })()`);
      // The brief in the model's words, where the revision has it.
      await load({ monitors: false, nextUp: { show: true, side: 'right', tab: 'brief', modelBrief: true } });
      await sleep(1500);
      await save('brief-model');
      report.checks.modelBrief = await run('!!document.querySelector("[data-model-brief]")');
      // Other sides, beside the Monitors dock.
      await load({ monitors: true, nextUp: { show: true, side: 'left', tab: 'next' } });
      await save('left-with-monitors');
      await load({ monitors: false, nextUp: { show: true, side: 'bottom', tab: 'brief' } });
      await save('bottom');
      // Motion: the Next up toggle opening and closing the panel.
      await load({ monitors: false, nextUp: { show: false, side: 'right', tab: 'brief' } });
      const frames = [await frame()];
      await click('[data-panel-toggle="next-up"]');
      for (let i = 0; i < 10; i++) { frames.push(await frame()); await sleep(30); }
      await sleep(400); frames.push(await frame());
      await click('[aria-label="Hide Next up"]');
      for (let i = 0; i < 10; i++) { frames.push(await frame()); await sleep(30); }
      await sleep(400); frames.push(await frame());
      const gif = path.join(out, `toggle-motion-${phase}.gif`);
      writeGif(gif, frames, 6);
      report.captures.push(gif);
      report.checks.closedAfter = await run('!document.querySelector(".next-up")');
    }
  } catch (error) { report.errors.push(error.stack || String(error)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
}).catch(e => { console.error(e); app.exit(1); });
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort */ } });
