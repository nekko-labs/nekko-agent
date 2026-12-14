// The composer's control rows on one grid: every control in the bar and the row
// under it stands the same height and shares the row's centre line, gaps are
// 8px, and the context meter sits on the row. Captures a wall window and a chat
// pane, new and in-chat, at desktop and narrow widths, in Dusk and Light Nekko.
// Real ChatPane via the layout fixture's showFolderComposer; synthetic bridge only.
// Hidden, off-screen, non-focusable; renderer input only.
//   NEKKO_LAYOUT_SANDBOX=composer-layout-sandbox.cjs NEKKO_TEST_LABEL=composer-after node apps/desktop/scripts/layout-evidence-integration.cjs
// Baseline: add NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=composer-before (records metrics, skips assertions).
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
const before = !!process.env.NEKKO_TEST_SOURCE;
app.commandLine.appendSwitch('force-device-scale-factor', '2');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { before, checks: [], captures: [], metrics: {}, errors: [] };
const DESK = { id: 'desk', name: 'Desktop', color: 1, icon: 'desktop', state: 'online', route: 'lan', read: true, change: true };
const SCENARIOS = [
  { name: 'wall-new', surface: 'window', clean: false, messages: false },
  { name: 'wall-chat', surface: 'window', clean: false, messages: true },
  { name: 'pane-new', surface: 'full', clean: true, messages: false },
  { name: 'pane-chat', surface: 'full', clean: false, messages: true },
];
const THEMES = [{ name: 'dark', theme: 'dark', preset: 'x-plum-dark' }, { name: 'light', theme: 'light', preset: 'x-plum-white' }];
const STILL = '*,*::before,*::after{transition:none!important;animation:none!important}';

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1000, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('show', () => report.errors.push('Became visible'));
  win.on('focus', () => report.errors.push('Took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push('console: ' + String(e.message).slice(0, 300)); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const check = (name, value) => { report.checks.push({ name, value: !!value }); };
  const shot = async (name, rect) => {
    for (let i = 0; i < 3; i++) { win.webContents.invalidate(); await sleep(80); await win.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: true }); }
    const file = path.join(out, name + '.png');
    fs.writeFileSync(file, (await win.capturePage(rect, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    await run(`localStorage.setItem('nekko.pieces', JSON.stringify({ mode: 'show', context: 'show', 'context-count': 'show', computers: 'show' })); 0`);
    await sleep(600);
    for (const theme of THEMES) for (const width of [1000, 400]) for (const sc of SCENARIOS) {
      const label = `${sc.name}-${width}-${theme.name}`;
      win.setContentSize(width, 760);
      await run(`layoutFixture.composerSeed = (r) => { ${sc.messages ? '' : 'r.messages = [];'} r.mode = 'agent'; }; 0`);
      await run(`layoutFixture.showFolderComposer(${js(sc.clean)}, true, ${js(sc.surface)}, '')`);
      await sleep(400);
      await run(`(()=>{const s=layoutFixture.store;s.setState({computers:${js([DESK])}, computerCatalogs:{}, settings:{...s.getState().settings, theme:${js(theme.theme)}, themePreset:${js(theme.preset)}}});s.getState().applyTheme();})()`);
      await sleep(500);
      await run(`(()=>{let s=document.getElementById('still-capture');if(!s){s=document.createElement('style');s.id='still-capture';document.head.appendChild(s);}s.textContent=${js(STILL)};})()`);
      await sleep(150);
      const m = await run(`(() => {
        const r = e => { const b = e.getBoundingClientRect(); return { x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10 }; };
        const visible = e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
        const controls = row => row ? [...row.querySelectorAll('button, [data-context-gauge], .context-bar')].filter(visible).filter(e => !e.parentElement.closest('button')).map(e => ({ label: (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 32), ...r(e) })) : [];
        const bar = document.querySelector('.composer-bar');
        const foot = document.querySelector('[data-composer-mode-row]');
        const model = document.querySelector('[data-clean-start-model], [data-composer-primary-row]');
        const box = document.querySelector('.composer');
        return { bar: controls(bar), foot: controls(foot), model: controls(model), composer: box ? r(box) : null,
          groups: !!document.querySelector('[data-chat-group-tag-button]'),
          overflow: document.documentElement.scrollWidth > innerWidth,
          rows: [bar, foot, model].filter(Boolean).map(e => ({ cls: e.className.split(' ')[0], ...r(e), border: getComputedStyle(e).borderTopWidth })) };
      })()`);
      report.metrics[label] = m;
      const section = await run(`(()=>{const e=document.querySelector('.composer-section');const b=e.getBoundingClientRect();return {x:Math.max(0,Math.floor(b.x)),y:Math.max(0,Math.floor(b.y-8)),width:Math.ceil(Math.min(innerWidth,b.width)),height:Math.ceil(b.height+16)}})()`);
      section.height = Math.min(section.height, 760 - section.y);
      await shot(label, section);
      if (!before) {
        check(label + ': no groups button in the composer', !m.groups);
        check(label + ': no page overflow', !m.overflow);
        for (const [rowName, list] of [['bar', m.bar], ['foot', m.foot], ['model', m.model]]) {
          const items = list.filter(c => c.h > 0);
          if (items.length < 2) continue;
          const heights = new Set(items.map(c => Math.round(c.h)));
          check(`${label}: ${rowName} controls share one height (${[...heights].join('/')})`, [...heights].every(h => h === 28 || h === 44));
          const centres = items.map(c => c.y + c.h / 2);
          check(`${label}: ${rowName} controls share one centre line`, Math.max(...centres) - Math.min(...centres) <= 1);
        }
        await run(`(()=>{const s=document.getElementById('still-capture');if(s)s.textContent='';})()`);
      }
    }
    report.background = { visible: win.isVisible(), focusable: win.isFocusable(), bounds: win.getBounds() };
    if (report.background.visible) throw Error('Unsafe window state');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    const failed = report.checks.filter(c => !c.value);
    console.log(JSON.stringify({ captures: report.captures.length, failed, errors: report.errors }, null, 2));
    win.destroy();
    app.exit(report.errors.some(e => !/^console:/.test(e)) || failed.length ? 1 : 0);
  }
});
