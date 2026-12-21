// Walks the first-run wizard (onboarding-evidence-fixture.tsx) step by step in a
// hidden, non-focusable window and captures each about-you step. No network, nekkod or real data.
// NEKKO_TEST_LABEL=before captures only what main has: the welcome and the next step.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
// Escape code delimiters and line separators before embedding JSON in evaluated code.
const js = v => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const label = process.env.NEKKO_TEST_LABEL || 'head';
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1200, height: 800, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [], checks: {} };
  win.on('show', () => report.errors.push('Window became visible'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) report.checks.consoleErrors = [...(report.checks.consoleErrors || []), message.slice(0, 200)]; });
  const run = s => win.webContents.executeJavaScript(s, true);
  const png = async () => (await win.capturePage(undefined, { stayHidden: true })).toPNG();
  const shot = async name => { await sleep(400); const f = path.join(out, `${name}-${label}.png`); fs.writeFileSync(f, await png()); report.captures.push(f); };
  const click = text => run(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === ${js(text)}); if (!b) return false; b.click(); return true; })()`);
  const type = (sel, value) => run(`(() => { const i = document.querySelector(${js(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${js(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const step = () => run("document.querySelector('[role=dialog] section')?.getAttribute('aria-label')");
  const primary = () => run("(() => { const b = document.querySelector('[data-testid=setup-nav] .btn-primary'); if (!b) return false; b.click(); return true; })()");
  // Walks the model pages until `stop` (or until setup closes when stop is null), one shot each.
  const walkModels = async (prefix, stop) => {
    const seen = [];
    for (let i = 0; i < 6; i++) {
      const at = await step();
      if (!at || at === stop) break;
      seen.push(at);
      await shot(prefix + '-' + i + '-' + at.toLowerCase().replace(/\W+/g, '-'));
      if (!(await click('Skip step'))) await primary();
      await sleep(700);
    }
    return seen;
  };
  try {
    // A hidden window doesn't tick CSS animations, so stills use reduced motion
    // (each animation's last frame). onboarding-evidence-gif.mjs records the motion.
    await win.loadFile(path.join(out, 'index.html'));
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    for (let i = 0; i < 100 && !(await run("!!document.querySelector('[data-testid=\"Nekko Agent setup\"] .setup-welcome')")); i++) await sleep(100);
    report.checks.theme = await run('document.documentElement.dataset.theme');
    await sleep(1200);
    await shot('1-welcome');
    if (label === 'before') {
      // main's wizard: Welcome, name, email, work, detail, look, then the end.
      await click('Next');
      for (const n of ['2-name', '3-email', '4-work', '5-detail', '6-look']) { await sleep(500); await shot(n); await click('Next'); }
      report.success = report.errors.length === 0; return;
    }
    report.checks.noSkipSetup = !(await click('Skip setup'));
    report.checks.noBackOnHello = await run("![...document.querySelectorAll('[role=dialog] button')].some(b => b.textContent.trim() === 'Back')");
    report.checks.termsLine = await run("document.querySelector('[role=dialog]').textContent.includes('By clicking “Let’s go” you agree to the Terms of service and Privacy policy.')");
    await click('Let’s go'); await sleep(400);
    report.checks.afterWelcome = await step();
    report.checks.terms = await run('window.onboardingFixture.settings.onboarding?.terms');
    // Escape must not end setup.
    await run("document.querySelector('[role=dialog]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    report.checks.escapeStays = !!(await run("!!document.querySelector('[data-testid=\"Nekko Agent setup\"]')"));
    // Hello's agreement and button follow its text; the Updates page is gone (it is a pop-up after setup).
    report.checks.noUpdatesPage = report.checks.afterWelcome === 'You';
    await type('#setup-name', 'Philip');
    for (const use of ['Software', 'Design']) await click(use);
    // "Familiar with AI?" Yes: stored as firstTimeAI false.
    await click('Yes');
    await shot('3-you');
    await click('Next'); await sleep(500);
    report.checks.youSaved = await run('(({ userName, uses, workProfile, firstTimeAI }) => ({ userName, uses, workProfile, firstTimeAI }))(window.onboardingFixture.settings)');
    // Models, Cloud models, Setting up and Your old chats: Skip step where offered (Cloud models), else the primary button, to Make it yours.
    report.checks.modelPages = await walkModels('4', 'Make it yours');
    report.checks.importPage = report.checks.modelPages.includes('Your old chats');
    report.checks.lastStep = await step();
    await shot('6-make-it-yours');
    await run(`document.querySelector('[role=dialog] [role=switch][aria-label="Connect to the internet"]').click()`);
    await shot('6-internet-off');
    await click('Keep it on');
    await click('Done'); await sleep(500);
    report.checks.settings = await run('(({ userName, workProfile, defaultSavedModeId, telemetry, onboarding, commandWall }) => ({ userName, workProfile, defaultSavedModeId, telemetry: telemetry && { enabled: telemetry.enabled, terms: telemetry.terms }, completed: !!onboarding?.completedAt, step: onboarding?.step, dock: commandWall?.dock && { show: commandWall.dock.show } }))(window.onboardingFixture.settings)');
    report.checks.closed = await run("!document.querySelector('[role=dialog][data-testid=\"Nekko Agent setup\"]')");
    // The Nekko Cloud pop-up follows setup: an X, no Optional, no Not now; Keep me posted joins the list and closes it.
    await sleep(600);
    report.checks.popup = await run("(() => { const d = document.querySelector('[role=dialog][aria-labelledby=updates-offer-title]'); return d && { optional: d.textContent.includes('Optional'), x: !!d.querySelector('button[aria-label=Close]'), notNow: d.textContent.includes('Not now') }; })()");
    await shot('2-updates-popup');
    await run("[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.includes('Nekko Cloud?')).click()");
    await shot('2-updates-popup-cloud');
    await type('input[type=email]', 'philip@example.com');
    await click('Keep me posted'); await sleep(2200);
    report.checks.joined = await run('window.onboardingFixture.joined');
    report.checks.popupClosedOnce = await run("!document.querySelector('[role=dialog][aria-labelledby=updates-offer-title]') && window.onboardingFixture.settings.onboarding?.cloudOffer");
    // A second computer: signing in from You brings the account's answers back (#4621).
    await win.loadFile(path.join(out, 'index.html'), { query: { account: '1' } });
    for (let i = 0; i < 100 && !(await run("!!document.querySelector('[data-testid=\"Nekko Agent setup\"] .setup-welcome')")); i++) await sleep(100);
    await click('Let’s go'); await sleep(400);
    await click('Sign in'); await sleep(800);
    await shot('7-signed-in-window');
    await run("document.querySelector('[data-testid=\"cw-close\"]').click()");
    await sleep(800);
    await shot('7-after-sign-in');
    report.checks.restored = await run("document.querySelector('[role=dialog] h1')?.textContent");
    if (report.checks.restored?.startsWith('Welcome back')) {
      await click('Set up this computer'); await sleep(400);
      report.checks.restoredNext = await step();
      report.checks.restoredPages = await walkModels('8', null);
      await sleep(600);
      report.checks.restoredClosed = await run("!document.querySelector('[role=dialog][data-testid=\"Nekko Agent setup\"]')");
      report.checks.restoredSettings = await run('(({ userName, uses, workProfile, themePreset, telemetry }) => ({ userName, uses, workProfile, themePreset, telemetry }))(window.onboardingFixture.settings)');
      report.checks.savedAnswers = await run('window.onboardingFixture.saved');
    }
    if (win.isVisible() || win.isFocused()) report.errors.push('visible or focused');
    report.success = report.errors.length === 0 && (label === 'before' || (report.checks.noSkipSetup && report.checks.escapeStays && report.checks.closed && (label === 'main' || report.checks.restoredClosed)));
  } catch (e) { report.errors.push(String(e.stack || e)); report.success = false; }
  finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2)); win.destroy(); app.exit(report.success ? 0 : 1);
  }
});
