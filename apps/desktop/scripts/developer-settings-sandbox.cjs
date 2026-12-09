// Drives Settings > Developer (developer-settings-fixture.tsx) in a hidden, non-focusable
// window: the page with no dev-server flag, a flag and Reset all with Undo, Reset setup
// with Undo, Open a state and its title bar pill, and Replay from You. No network,
// nekkod or real data.
// NEKKO_TEST_LABEL=before (with NEKKO_TEST_SOURCE=main) captures only where the
// Developer settings were on main: Settings > System.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const label = process.env.NEKKO_TEST_LABEL || 'head';
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1200, height: 800, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [], checks: {} };
  win.on('show', () => report.errors.push('Window became visible'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) report.checks.consoleErrors = [...(report.checks.consoleErrors || []), message.slice(0, 200)]; });
  const run = s => win.webContents.executeJavaScript(s, true);
  // A hidden window does not advance CSS animations: finish the finite ones (entrances) before a still.
  const settle = () => run('document.getAnimations().forEach((a) => { try { if (a.effect.getComputedTiming().iterations !== Infinity) a.finish(); } catch {} })');
  const shot = async name => { await sleep(400); await settle(); win.webContents.invalidate(); await sleep(300); const f = path.join(out, `${name}-${label}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const page = "document.querySelector('#settings-developer')";
  const setup = "document.querySelector('[data-testid=\"Nekko Agent setup\"]')";
  const saved = k => run(`JSON.parse(JSON.stringify(window.developerFixture.settings.${k} ?? null))`);
  const clickText = (root, text) => run(`[...${root}.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
  const undo = async () => { await run("[...document.querySelectorAll('[data-toast-action]')].at(-1).click()"); await sleep(500); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run("!!document.querySelector('.titlebar-heading')")); i++) await sleep(100);
    await sleep(1200);
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

    if (label === 'before') {
      await run("window.developerFixture.openSettings('developer')");
      await sleep(800);
      await shot('1-settings');
      report.success = report.errors.length === 0;
      return;
    }

    await run("window.developerFixture.openSettings('developer')");
    await sleep(800);
    report.checks.pageShown = await run(`!!${page} && !${page}.hidden`);
    report.checks.sections = await run(`[...${page}.querySelectorAll('section[id]')].map(s => s.id)`);
    report.checks.systemHasNoDeveloper = await run("!document.querySelector('#settings-system #experimental, #settings-system #developer-controls')");
    report.checks.railHasDeveloper = await run("[...document.querySelectorAll('.settings-nav-item')].some(b => b.textContent.trim() === 'Developer' && b.getAttribute('aria-current') === 'page')");
    await shot('1-developer');

    await run(`${page}.querySelector('[role=switch][aria-label="Design board"]').click()`);
    await sleep(500);
    report.checks.flagSaved = await saved('experimental');
    report.checks.changedMarker = await run(`${page}.querySelector('#experimental').textContent.includes('Changed')`);
    report.checks.designInRail = await run("[...document.querySelectorAll('nav a, nav button')].some(e => /Design/.test(e.textContent + (e.getAttribute('aria-label') || '')))");
    await shot('2-flag-on');
    await clickText(`${page}.querySelector('#experimental')`, 'Reset all');
    await sleep(500);
    report.checks.flagAfterReset = (await saved('experimental'))?.design ?? null;
    await undo();
    report.checks.flagAfterUndo = (await saved('experimental'))?.design ?? null;

    // Open a state: each opens its screen off the Settings page; the pill says so and Restore ends it.
    const pill = "document.querySelector('.dev-state-pill')?.textContent.trim() ?? null";
    const backToPage = async () => { await run("window.developerFixture.openSettings('dev-states')"); await sleep(600); };
    report.checks.pillBefore = await run(pill);
    await clickText(`${page}.querySelector('#dev-states')`, 'First local model');
    await sleep(1500);
    report.checks.firstLocalModel = await run("document.querySelector('[data-first-local-model]')?.dataset.firstLocalModel ?? null");
    report.checks.pillLocalModel = await run(pill);
    await shot('4-first-local-model');
    await backToPage();
    await clickText(`${page}.querySelector('#dev-states')`, 'First chat');
    await sleep(1500);
    report.checks.firstChat = await run("document.body.textContent.includes('What should we work on, Philip?')");
    report.checks.pillFirstChat = await run(pill);
    await shot('5-first-chat');
    await run("document.querySelector('.dev-state-pill').click()");
    await sleep(300);
    report.checks.pillAfterRestore = await run(pill);
    await backToPage();
    await clickText(`${page}.querySelector('#dev-states')`, 'First chat');
    await sleep(800);
    await backToPage();
    report.checks.restoreOnPage = await run(`[...${page}.querySelectorAll('#dev-states button')].some(b => b.textContent.trim() === 'Restore')`);
    await shot('6-open-a-state');
    await clickText(`${page}.querySelector('#dev-states')`, 'Restore');
    await sleep(300);
    report.checks.pillAfterPageRestore = await run(pill);

    const before = await saved('onboarding');
    await clickText(`${page}.querySelector('#dev-setup')`, 'Reset');
    await sleep(500);
    report.checks.setupAfterReset = await saved('onboarding');
    await undo();
    report.checks.setupRestored = JSON.stringify(await saved('onboarding')) === JSON.stringify(before);

    report.checks.themeBefore = await saved('theme');
    await run(`(() => { const s = ${page}.querySelector('#dev-replay-step'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'you'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await clickText(`${page}.querySelector('#dev-setup')`, 'Replay');
    for (let i = 0; i < 30 && !(await run(`!!${setup}`)); i++) await sleep(100);
    await sleep(600);
    report.checks.replayStep = await run(`${setup}?.querySelector('section')?.getAttribute('aria-label') ?? null`);
    report.checks.themeAfter = await saved('theme');
    report.checks.termsKept = !!(await saved('onboarding'))?.terms;
    await shot('3-replay-you');

    // Setup still saves its page after a replay (StrictMode included).
    await clickText(setup, 'Continue');
    await sleep(800);
    report.checks.stepSavedAfterReplay = (await saved('onboarding'))?.step ?? null;

    if (win.isVisible() || win.isFocused()) report.errors.push('visible or focused');
    const c = report.checks;
    report.success = report.errors.length === 0 && c.pageShown && c.railHasDeveloper && c.systemHasNoDeveloper
      && ['dev-setup', 'experimental', 'developer-controls'].every(id => c.sections.includes(id))
      && c.flagSaved?.design === true && c.changedMarker && c.designInRail && c.flagAfterReset === false && c.flagAfterUndo === true
      && c.setupAfterReset?.step === 'welcome' && !c.setupAfterReset?.completedAt && c.setupRestored
      && c.pillBefore === null && c.firstLocalModel === 'choose' && c.pillLocalModel === 'Simulating First local model · Restore'
      && c.firstChat && c.pillFirstChat === 'Simulating First chat · Restore' && c.pillAfterRestore === null && c.restoreOnPage && c.pillAfterPageRestore === null
      && c.replayStep && c.themeAfter === c.themeBefore && c.termsKept && c.stepSavedAfterReplay === 'providers';
  } catch (e) { report.errors.push(String(e.stack || e)); report.success = false; }
  finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2)); win.destroy(); app.exit(report.success ? 0 : 1);
  }
});
