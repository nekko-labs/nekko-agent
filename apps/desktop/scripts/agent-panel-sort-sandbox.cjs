// Matched Agents panel stills and drag motion (#4556), with synthetic chats only.
// NEKKO_FIXTURE=agent-panel-sort-fixture.tsx NEKKO_SANDBOX=agent-panel-sort-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
// Add NEKKO_TEST_REVISION=<base> for the before captures.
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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-sort-evidence-'));
app.setPath('userData', profile);
app.dock?.hide();
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = { phase, revision, captures: [], errors: [] };
const panelCrop = { x: 6, y: 8, width: 354, height: 620 };
const menuCrop = { x: 6, y: 8, width: 844, height: 375 };
const ids = (...numbers) => numbers.map(n => `chat:d${n}`);

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const displays = screen.getAllDisplays().map(d => d.bounds);
  const x = Math.min(...displays.map(b => b.x)) - 2200;
  const y = Math.min(...displays.map(b => b.y)) - 1800;
  const win = new BrowserWindow({ x, y, width: 900, height: 700, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('show', () => { report.errors.push('Window showed'); win.hide(); });
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = script => win.webContents.executeJavaScript(script);
  const background = () => {
    const bounds = win.getBounds();
    const state = { bounds, viewport: win.getContentSize(), visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable() };
    assert(!state.visible && !state.focused && !state.focusable, JSON.stringify(state));
    assert(displays.every(d => bounds.x + bounds.width <= d.x || bounds.x >= d.x + d.width || bounds.y + bounds.height <= d.y || bounds.y >= d.y + d.height), JSON.stringify(state));
    return state;
  };
  const capture = async rect => {
    background();
    const image = await win.capturePage(rect, { stayHidden: true, stayAwake: false });
    assert(!image.isEmpty(), 'Empty renderer capture');
    return image.toPNG();
  };
  const save = (name, buffer) => {
    const file = path.join(out, `${name}-${phase}-${revision.slice(0, 9)}.png`);
    fs.writeFileSync(file, buffer);
    report.captures.push(file);
  };
  const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const menu = async name => {
    await click('[data-agent-view-button]');
    await sleep(110);
    await click(`[data-view-menu-row="${name}"]`);
    await sleep(240);
  };
  const choose = label => run(`[...document.querySelectorAll('[data-agent-view-submenu] [role="menuitemradio"]')].find(e => e.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const closeMenu = () => run(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
  const done = '[data-agent-group="status:done"]';
  const state = () => run(`(() => {
    const done = document.querySelector(${JSON.stringify(done)});
    const gap = done.querySelector('.card-drop-space[data-open]');
    return {
      order: [...done.querySelectorAll('[data-agent-card]')].map(e => e.dataset.agentCard),
      gapHeight: gap?.getBoundingClientRect().height ?? 0,
      savedOrder: localStorage.getItem('nekko.agentPanelOrder'),
      draggableHeadings: [...done.querySelectorAll('[data-chat-group-heading]')].filter(e => e.draggable).length,
    };
  })()`);
  const beginDrag = (id, target, hoverTarget = target) => run(`(() => {
    const row = document.querySelector(${JSON.stringify(`[data-agent-card="chat:${id}"]`)});
    const target = document.querySelector(${JSON.stringify(target)});
    const hover = document.querySelector(${JSON.stringify(hoverTarget)});
    const r = row.getBoundingClientRect();
    const dt = new DataTransfer();
    if (!row.draggable) throw Error('Chat is not draggable');
    window.fixtureDrag = { row, target, r, h: hover.getBoundingClientRect(), dt };
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, clientX: r.left + 90, clientY: r.top + 20, dataTransfer: dt }));
    if (!dt.types.includes('application/x-nekko-agent')) throw Error('Chat drag did not start');
  })()`);
  const drag = (type, fraction = 1) => run(`(() => {
    const { row, target, r, h, dt } = window.fixtureDrag;
    const y = r.bottom + (h.top + h.height * 0.25 - r.bottom) * ${fraction};
    target.dispatchEvent(new DragEvent(${JSON.stringify(type)}, { bubbles: true, cancelable: true, clientX: r.left + 90, clientY: y, dataTransfer: dt }));
    if (${JSON.stringify(type)} === 'drop') row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  })()`);

  try {
    background();
    await win.loadFile(path.join(source, 'index.html'));
    for (let i = 0; i < 75 && !await run(`!!document.querySelector(${JSON.stringify(done + ' [data-agent-card]')})`); i++) await sleep(80);
    await sleep(550);
    report.background = background();
    report.initial = await state();
    assert.deepEqual(report.initial.order, baseline ? ids(3, 4, 2, 5, 6, 1) : ids(1, 2, 5, 3, 4, 6));
    assert.equal(report.initial.draggableHeadings, baseline ? 2 : 0);
    const opening = await capture(panelCrop);
    save('done-group', opening);
    await menu('sort');
    report.sort = await run(`Array.from(document.querySelectorAll('[data-agent-view-submenu="sort"] [role="menuitemradio"]'), e => [e.textContent.trim(), e.getAttribute('aria-checked') === 'true'])`);
    assert.deepEqual(report.sort.filter(([, checked]) => checked).map(([label]) => label), baseline ? ['Manual'] : ['Last updated', 'Descending']);
    assert.deepEqual(report.sort.map(([label]) => label).slice(0, baseline ? 4 : 3), [...(baseline ? ['Manual'] : []), 'Last updated', 'Date created', 'Name']);
    save('sort-menu', await capture(menuCrop));
    await closeMenu();

    await beginDrag('d6', done, `${done} [data-agent-card="chat:d3"]`);
    const frames = [opening, opening];
    for (let i = 1; i <= 10; i++) {
      await drag('dragover', i / 10);
      await sleep(105);
      frames.push(await capture(panelCrop));
    }
    report.carry = await state();
    await drag('drop');
    for (let i = 0; i < 8; i++) {
      await sleep(105);
      frames.push(await capture(panelCrop));
    }
    report.final = await state();
    assert.equal(report.carry.gapHeight > 10, Boolean(baseline));
    assert.equal(report.final.savedOrder !== report.initial.savedOrder, Boolean(baseline));
    if (!baseline) assert.deepEqual(report.final.order, report.initial.order);
    save('drag-held', frames[11]);
    const recording = path.join(out, `drag-${phase}-${revision.slice(0, 9)}.gif`);
    writeGif(recording, frames, 12);
    report.captures.push(recording);

    await menu('group');
    await choose('Profile');
    await closeMenu();
    await sleep(250);
    report.profiles = await run(`Array.from(document.querySelectorAll('[data-agent-group^="profile:"]'), g => ({
      key: g.dataset.agentGroup,
      marks: Array.from(g.querySelectorAll('[data-profile-mark]'), e => e.dataset.profileMark),
      cards: Array.from(g.querySelectorAll('[data-agent-card]'), e => e.dataset.agentCard),
    }))`);
    assert.deepEqual(report.profiles, [
      { key: 'profile:p_personal', marks: ['p_personal'], cards: baseline ? ids(2, 5, 6, 1) : ids(1, 2, 5, 6) },
      { key: 'profile:p_work', marks: ['p_work'], cards: ids(3, 4) },
    ]);
    save('profile-groups', await capture(panelCrop));

    if (!baseline) {
      // These filing gestures still use the real panel/store paths. Only the host writes are stubbed.
      for (const [id, target] of [
        ['d1', '[data-chat-group-cluster="Frontend fixes"]'],
        ['d2', '[data-agent-group="profile:p_personal"]'],
      ]) {
        await beginDrag(id, target);
        await drag('dragover');
        await sleep(100);
        await drag('drop');
      }
      await menu('group');
      await choose('Project');
      await closeMenu();
      await beginDrag('d1', '[data-agent-group="p1"]');
      await drag('drop');
      // Empty projects only become targets once the drag starts, so retarget after the render.
      await beginDrag('d1', '[data-agent-group="p1"]');
      await sleep(150);
      await run(`void (window.fixtureDrag.target = document.querySelector('[data-agent-group="p2"]'))`);
      await drag('dragover');
      await sleep(150);
      await drag('drop');
      await sleep(150);
      report.writes = await run('window.fixtureWrites');
      assert.deepEqual(report.writes, [
        ['options', 'd1', { chatGroup: 'g_frontend01' }],
        ['options', 'd2', { chatGroup: null }],
        ['project', 'd1', 'p2'],
      ]);
    }
  } catch (error) { report.errors.push(error.stack || String(error)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  app.exit(report.errors.length ? 1 : 0);
}).catch(e => { console.error(e); app.exit(1); });
process.on('exit', () => fs.rmSync(profile, { recursive: true, force: true }));
