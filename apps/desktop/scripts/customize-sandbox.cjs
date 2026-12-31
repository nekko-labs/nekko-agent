// Isolated full-app evidence. Never connects to a real host or shows a window.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
useProfile(app, out);
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1280, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [] };
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const shot = async name => { await sleep(600); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(name); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let n = 0; n < 50 && !(await run("!!document.querySelector('[aria-label=\"Agent panel view options\"]')")); n++) await sleep(200);
    await sleep(600);
    await run("document.querySelector('.zones-intro button[aria-label=\"Close\"]')?.click()");
    await sleep(600);
    await run("document.querySelector('[data-first-prompt-intro-skip]')?.click()");
    await sleep(300);
    if (await run("!!document.querySelector('[role=dialog]')")) throw new Error('Unexpected intro dialog blocks the baseline surface');
    await shot('agents');
    await run("document.querySelector('[aria-label=\"Agent panel view options\"]').click()");
    await shot('view-options');
    // The event the account menu's Customize sends.
    await run("document.querySelector('[aria-label=\"Agent panel view options\"]').click(); window.dispatchEvent(new Event('nekko:customize'))");
    // The app rests its animations while its window is unfocused, as this hidden one always is.
    await run("delete document.documentElement.dataset.appInactive");
    await sleep(400);
    if (!(await run("!!document.querySelector('.customize-experience')"))) throw new Error('Customize did not open');
    {
      await run("document.querySelector('.customize-experience [title=Nekko]').click()");
      await shot('experience');
      // Works against the page before 2026-12-31 too (a select, and Working steps first), for the before captures.
      const redesigned = await run("!!document.querySelector('[data-tone]')");
      const panel = "document.querySelector('.customize-panel')";
      await run(redesigned ? "document.querySelector('[data-tone=Friendly]').click()" : "(() => { const s = document.querySelector('[aria-label=\"Agent tone\"]'); s.value = 'Friendly'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
      await sleep(1200);
      report.toneSaved = await run("layoutFixture.store.getState().settings.systemInstructions?.includes('<nekko-tone>\\nFriendly')");
      if (!report.toneSaved) throw new Error('Tone was not saved');
      report.toneMotion = await run("[...document.querySelectorAll('[data-tone=Friendly] .tone-step')].map(p => getComputedStyle(p).opacity + ' ' + p.getAnimations().map(a => a.playState + a.currentTime))");
      if (report.toneMotion.some(t => !t.startsWith('1'))) throw new Error('The picked tone did not finish drawing');
      await shot('experience-friendly');
      if (redesigned) {
        await run("document.querySelector('[data-tone=Friendly]').focus()");
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
        await sleep(1200);
        report.arrowPicked = await run("document.activeElement.dataset.tone + ' ' + document.activeElement.getAttribute('aria-checked')");
        if (report.arrowPicked !== 'Professional true') throw new Error('The arrow key did not pick the next tone');
        const open = () => run("[...document.querySelectorAll('.steps-chat')].map(c => Math.round(c.querySelector('.steps-fold').getBoundingClientRect().height))");
        const frames = [];
        const record = async ms => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) frames.push((await win.capturePage({ x: 180, y: 380, width: 920, height: 490 }, { stayHidden: true })).resize({ width: 920 }).toPNG()); };
        await run(`${panel}.scrollTo(0, 1e6)`);
        await sleep(150);
        await record(5200);
        await shot('steps-smart');
        report.steps = { smart: await open() };
        for (const steps of ['show', 'fold', 'smart']) {
          await run(`document.querySelector('[data-steps=${steps}]').click()`);
          await record(1500);
          report.steps[steps] = await open();
          if (steps !== 'smart') await shot(`steps-${steps}`);
        }
        if (JSON.stringify(report.steps.fold) !== '[0,0]' || report.steps.smart[1] !== 0 || !report.steps.smart[0] || !report.steps.show[1]) throw new Error('Working steps did not fold as chosen');
        require('./evidence-gif.cjs')(path.join(out, 'steps.gif'), frames, 10);
        report.overflow = await run(`${panel}.scrollWidth - ${panel}.clientWidth`);
        win.setContentSize(400, 900);
        await sleep(400);
        for (const [i, y] of [0, 560, 1e6].entries()) { await run(`${panel}.scrollTo(0, ${y})`); await shot(`narrow-${i}`); }
        report.narrowOverflow = await run(`${panel}.scrollWidth - ${panel}.clientWidth`);
        win.setContentSize(1280, 900);
        await run(`${panel}.scrollTo(0, 0); document.querySelector('.customize-theme .theme-mode-toggle').click()`);
        await sleep(2000);
        await shot('experience-light');
        report.lightInk = await run("[...document.querySelectorAll('.customize-page .quiet-row span.font-medium')].slice(0, 1).map(e => getComputedStyle(e).color + ' ' + getComputedStyle(document.body).color)");
      }
      for (const tab of ['Connectors', 'Skills', 'Experience']) {
        await run(`document.getElementById('customize-${tab}').click()`);
        await shot(`tab-${tab.toLowerCase()}`);
        if (!(await run(`document.getElementById('customize-${tab}').getAttribute('aria-selected') === 'true'`))) throw new Error(`Tab ${tab} did not activate`);
      }
    }
    report.hidden = !win.isVisible();
    report.text = await run('document.body.innerText');
  } catch (e) { report.errors.push(String(e.stack || e)); process.exitCode = 1; }
  if (report.errors.length || !report.hidden) process.exitCode = 1;
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(process.exitCode || 0);
});
