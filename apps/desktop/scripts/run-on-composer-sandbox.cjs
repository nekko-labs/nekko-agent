// Run on in a new chat's composer: the chip before the folder, its menu, and the Mode
// panel's Run on tiles, with a connected Desktop. Real ChatPane via the layout fixture's
// showFolderComposer; synthetic bridge only. Hidden, off-screen, non-focusable; renderer input only.
//   NEKKO_LAYOUT_SANDBOX=run-on-composer-sandbox.cjs NEKKO_TEST_LABEL=after node apps/desktop/scripts/layout-evidence-integration.cjs
// Baseline: add NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=before. PNGs land in .shots/run-on-composer.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
const before = !!process.env.NEKKO_TEST_SOURCE;
const prefix = before ? 'before-' : 'after-';
const shots = path.resolve(out, '../../../.shots/run-on-composer');
fs.mkdirSync(shots, { recursive: true });
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
app.disableHardwareAcceleration();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { before, checks: [], captures: [], errors: [], notes: {} };
const DESK = { id: 'desk', name: 'Desktop', color: 1, icon: 'desktop', state: 'online', route: 'lan', read: true, change: true };
const LAB = { id: 'lab', name: 'Lab PC', color: 2, state: 'offline', route: null, read: true, change: true };
const CATALOG = { providers: [], workspaces: [{ id: 'ws_a', name: 'nekko-agent', path: 'D:/code/nekko-agent', addedAt: 1 }, { id: 'ws_b', name: 'pathtraveled', path: 'D:/code/pathtraveled', addedAt: 1 }] };

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1300, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('show', () => report.errors.push('Became visible'));
  win.on('focus', () => report.errors.push('Took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push('console: ' + String(e.message).slice(0, 300)); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const has = sel => run(`!!document.querySelector(${js(sel)})`);
  const wait = async sel => { for (let i = 0; i < 80; i++) { if (await has(sel)) return; await sleep(100); } throw Error('Missing ' + sel); };
  const click = sel => run(`document.querySelector(${js(sel)}).click()`);
  const check = (name, value) => { report.checks.push({ name, value }); };
  const rectOf = sel => run(`(()=>{const e=document.querySelector(${js(sel)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()`);
  const crop = (rects, pad = 8) => {
    const r = rects.filter(Boolean);
    const x0 = Math.max(0, Math.floor(Math.min(...r.map(a => a.x)) - pad)), y0 = Math.max(0, Math.floor(Math.min(...r.map(a => a.y)) - pad));
    const x1 = Math.ceil(Math.max(...r.map(a => a.x + a.width)) + pad), y1 = Math.ceil(Math.max(...r.map(a => a.y + a.height)) + pad);
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  };
  const shot = async (name, rect) => {
    await sleep(200);
    await win.capturePage(rect, { stayHidden: true }); // first capture can be stale on a hidden window
    await sleep(100);
    const file = path.join(shots, prefix + name + '.png');
    fs.writeFileSync(file, (await win.capturePage(rect, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  try {
    win.setContentSize(1300, 900);
    await win.loadURL('about:blank');
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    await sleep(900);
    await run(`layoutFixture.composerSeed = (r) => { r.messages = []; window.__chatRecord = r; }; 0`);
    await run(`localStorage.setItem('nekko.pieces', JSON.stringify({ mode: 'show' })); 0`);
    await run(`layoutFixture.showFolderComposer(false, true, 'full', '')`);
    await wait('.composer'); await sleep(600);
    await run(`(()=>{const s=layoutFixture.store;s.setState({computers:${js([DESK, LAB])}, computerCatalogs:{desk:${js(CATALOG)}}})})()`);
    await sleep(500);
    const row = '[data-composer-mode-row]';
    await wait(row);
    if (!before) await wait('[data-run-on]');
    check('Run on chip sits before the folder button', before || await run(`(()=>{const r=document.querySelector('[data-run-on]'), f=document.querySelector('.composer-folders');return !!r&&!!f&&!!(r.compareDocumentPosition(f)&Node.DOCUMENT_POSITION_FOLLOWING)})()`));
    await shot('1-composer-row', crop([await rectOf('.composer')], 12));
    if (!before) {
      await click('[data-run-on]');
      await wait('[data-run-on-menu]'); await sleep(400);
      check('menu lists Desktop with its folders', await has('[data-run-on-choice="desk"]') && await has('[data-run-on-folder="ws_a"]'));
      check('offline Lab PC is greyed', await run(`document.querySelector('[data-run-on-choice="lab"]').disabled`));
      await shot('2-run-on-menu', crop([await rectOf('[data-run-on-menu]'), await rectOf('[data-run-on]')], 12));
      await click('[data-run-on]'); await sleep(300);
    }
    await click('[data-chat-mode-button]');
    await wait('[data-mode-panel]'); await sleep(500);
    if (!before) check('Mode panel Run on offers Desktop', await has('section[aria-label="Environment"] [data-run-on-choice="desk"]'));
    await shot('3-mode-environment', crop([await rectOf('section[aria-label="Environment"]')], 12));
    report.background = { visible: win.isVisible(), focused: win.isFocused(), bounds: win.getBounds() };
    if (report.background.visible || report.background.focused) throw Error('Unsafe window state');
  } catch (e) { report.errors.push(String(e.stack || e)); report.notes.dom = await run(`[...document.querySelectorAll('button')].map(b => (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 30)).join(' | ')`).catch(() => null); }
  finally {
    fs.writeFileSync(path.join(shots, prefix + 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    win.destroy(); app.exit(report.errors.some(e => !/^console:/.test(e)) || report.checks.some(c => !c.value) ? 1 : 0);
  }
});
