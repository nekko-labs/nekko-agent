// Hidden What shows evidence on the real Settings view (settings-customize-fixture.tsx):
// a disposable profile, denied network and permissions, never shown or focused.
// NEKKO_LAYOUT_FIXTURE=settings-customize-fixture.tsx NEKKO_LAYOUT_SANDBOX=what-shows-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// With NEKKO_TEST_SOURCE pointing at an older checkout it captures that build's Simple mode page instead.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file:|data:|blob:)/.test(request.url) }));
  session.defaultSession.setPermissionRequestHandler((_window, _permission, done) => done(false));
  const win = new BrowserWindow({ width: 1280, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [], checks: {} };
  const run = code => win.webContents.executeJavaScript(code, true);
  win.on('focus', () => report.errors.push('Window took focus'));
  win.on('show', () => report.errors.push('Window became visible'));
  win.webContents.on('console-message', event => { if (event.level === 'error') report.errors.push(event.message); });
  const shot = async name => {
    // A hidden window paints only when asked: repaint through the 200ms fades before capturing.
    for (let i = 0; i < 6; i++) { win.webContents.invalidate(); await sleep(100); }
    await win.capturePage(undefined, { stayHidden: true });
    fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(name);
  };
  const ready = async () => { for (let i = 0; i < 60 && !await run('!!window.settingsFixture && !!document.querySelector(".settings-nav")'); i++) await sleep(200); };
  // A fresh install (nothing saved) or a computer that was in Detailed.
  const start = async (detailed) => {
    await run(`localStorage.clear(); localStorage.setItem('fixture.keepMode', '1'); ${detailed ? "localStorage.setItem('nekko.chatMode', 'expert');" : ''} location.reload()`).catch(() => {});
    await sleep(400); await ready(); await sleep(300);
    // Stills, not motion: a hidden window does not advance transitions, so settle every switch and fade at once.
    await run("document.head.insertAdjacentHTML('beforeend', '<style>*,*::before,*::after{transition:none!important;animation:none!important}</style>')");
  };
  const section = () => run('!!document.getElementById("what-shows")');
  const scrollTo = (id) => run(`document.getElementById(${JSON.stringify(id)})?.scrollIntoView({ block: 'start' })`);
  const page = () => run('[...document.querySelectorAll(".settings-nav button")].find(e => e.textContent.trim() === "Look and layout")?.click()');
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await ready();
    for (const width of [1280, 760]) {
      win.setContentSize(width, 900);
      await start(false); await page(); await sleep(300);
      const after = await section();
      await scrollTo(after ? 'what-shows' : 'settings-simple'); await shot(`fresh-${width}`);
      report.checks[`overflow-${width}`] = await run('document.documentElement.scrollWidth <= innerWidth');
    }
    win.setContentSize(1280, 900);
    await scrollTo('agents-wall'); await shot('agents-wall');
    report.checks.noWallLayoutRow = await run('!document.getElementById("wall-layout-setting")');
    if (await section()) {
      report.checks.oneSwitchPerPiece = await run('document.querySelectorAll("#what-shows [data-piece-row] [role=switch]").length === document.querySelectorAll("#what-shows [data-piece-row]").length');
      report.checks.noModes = await run('!/Detailed only|Preview Simple|What Simple shows/.test(document.getElementById("what-shows").textContent)');
      await scrollTo('what-shows');
      // Pointing at a hidden piece's switch brings it back in the sample as a dashed outline.
      await run('document.querySelector("[data-piece-row=stats]").dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }))');
      report.checks.hoverRings = await run('document.querySelector("[data-sample-chat] [data-piece=stats]").hasAttribute("data-hot") && getComputedStyle(document.querySelector("[data-sample-chat] [data-piece=stats]")).display !== "none"');
      await shot('hover-hidden-stats');
      await run('document.querySelector("[data-piece-row=stats]").dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }))');
      await run('document.querySelector("[data-piece-row=stats] [role=switch]").click()'); await run('document.querySelector("[data-piece-row=thinking] [role=switch]").click()');
      await sleep(300);
      report.checks.switchShows = await run('document.querySelector("[data-sample-chat] [data-piece=stats]").dataset.shown === "true" && document.querySelector("[data-piece-row=stats] [role=switch]").getAttribute("aria-checked") === "true"');
      report.checks.saved = await run('JSON.parse(localStorage.getItem("nekko.pieces")).stats === "show"');
      await shot('stats-and-reasoning-on');
      // Clicking a piece in the sample takes you to its switch.
      await run('document.querySelector("[data-sample-chat] [data-piece=cost]")?.click()');
      await run('document.querySelector("[data-sample-chat] [data-piece=model]").click()');
      report.checks.pointsToSwitch = await run('document.querySelector("[data-piece-row=model]").hasAttribute("data-hot")');
      await run('document.querySelector("[data-piece-row=model] [role=switch]").click()'); await sleep(300);
      report.checks.hideModel = await run('document.querySelector("[data-sample-chat] [data-piece=model]").dataset.shown === "false"');
      await shot('model-hidden');
    }
    await start(true); await page(); await sleep(300);
    await scrollTo((await section()) ? 'what-shows' : 'settings-simple'); await shot('from-detailed');
    if (await section()) report.checks.detailedCarriedOver = await run('[...document.querySelectorAll("#what-shows [data-piece-row] [role=switch]")].every(s => s.getAttribute("aria-checked") === "true")');
    if (win.isVisible() || win.isFocused()) report.errors.push('Fixture was visible or focused');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  finally {
    for (const [name, ok] of Object.entries(report.checks)) if (!ok) report.errors.push('Check failed: ' + name);
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    win.destroy(); app.exit(report.errors.length ? 1 : 0);
  }
});
