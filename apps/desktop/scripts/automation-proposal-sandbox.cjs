// The card of an automation drafted in a chat (#5804): the real ChatPane in a
// hidden, off-screen, non-focusable window with the network blocked. Launch with
//   NEKKO_LAYOUT_FIXTURE=automation-proposal-fixture.tsx NEKKO_LAYOUT_SANDBOX=automation-proposal-sandbox.cjs
//   node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Launch with layout-evidence-integration.cjs');
useProfile(app, out);
const report = { captures: [], checks: [], errors: [] };
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ title: 'Nekko automation proposal verification (isolated)', width: 1100, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } });
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const check = async (name, expression) => { const value = await run(expression); report.checks.push({ name, value }); if (!value) throw Error(name); };
  const shot = async name => { win.webContents.invalidate(); await win.capturePage(undefined, { stayHidden: true }); await sleep(120); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(name + '.png'); };
  const cdp = async (method, params) => { if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3'); return win.webContents.debugger.sendCommand(method, params); };
  const click = async selector => {
    const p = await run(`(() => { const e = document.querySelector('${selector}'); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    if (!p) throw Error('Missing ' + selector);
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...p });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...p });
    await sleep(500);
  };
  const load = async (theme, card) => {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture && !!window.proposalFixture')); i++) await sleep(100);
    await sleep(300);
    await run(`document.documentElement.dataset.theme='${theme}'`);
    await run(`proposalFixture.show('${card}')`);
    await sleep(900);
  };
  const state = s => `!!document.querySelector('[data-automation-proposal="${s}"]')`;
  const fits = `(() => { const r = document.querySelector('[data-automation-proposal]').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`;
  const untouched = 'proposalFixture.created.length === 0 && proposalFixture.updated.length === 0';
  try {
    for (const width of [1100, 390]) for (const theme of ['dark', 'light']) {
      const at = `${width}-${theme}`;
      win.setContentSize(width, 900);
      await load(theme, 'new');
      await check(`the draft is a card ${at}`, state('open'));
      await check(`it fits ${at}`, fits);
      await check(`nothing is saved by showing it ${at}`, untouched);
      await check(`every step is in full ${at}`, `document.querySelectorAll('[data-proposal-step]').length === 3 && document.body.innerText.includes('at most five things, the most urgent first.')`);
      await check(`Turn on is ready ${at}`, `!document.querySelector('[data-proposal-yes]').disabled`);
      await shot(`new-1-open-${at}`);
      await click('[data-proposal-yes]');
      await check(`one click saves it once, on ${at}`, `proposalFixture.created.length === 1 && proposalFixture.created[0].enabled === true`);
      await check(`it says so ${at}`, state('on'));
      await shot(`new-2-on-${at}`);
      await load(theme, 'new');
      await click('[data-proposal-no]');
      await check(`Not now saves nothing ${at}`, `${state('dismissed')} && ${untouched}`);
      await shot(`new-3-not-now-${at}`);
      await load(theme, 'refused');
      await check(`no model, no Turn on, and why ${at}`, `document.querySelector('[data-proposal-yes]').disabled && document.querySelector('[data-proposal-why]').innerText.includes('Pick another model')`);
      await shot(`refused-${at}`);
      await load(theme, 'change');
      await check(`a change shows before and after ${at}`, `document.querySelector('[data-proposal-field="when"]').innerText.includes('Before:') && !!document.querySelector('[data-proposal-step="new"]')`);
      await check(`the change fits ${at}`, fits);
      await shot(`change-1-open-${at}`);
      await click('[data-proposal-yes]');
      await check(`Keep saves all of it at once ${at}`, `${state('kept')} && proposalFixture.updated.length === 1 && proposalFixture.updated[0].patch.steps.length === 3 && proposalFixture.created.length === 0`);
      await shot(`change-2-kept-${at}`);
      await load(theme, 'asking');
      await check(`where it waits, what it shows and where a no goes are said ${at}`, `(() => { const t = document.querySelector('[data-automation-proposal]').innerText; return ['Waits for your yes', '[Shows what "Write the email" made]', 'If you say no, back to Write the email'].every((s) => t.includes(s)) && !t.includes('{{'); })()`);
      await check(`the asking card fits ${at}`, fits);
      await shot(`asking-${at}`);
      await load(theme, 'command');
      await check(`a command, its retry and its way on failure are said ${at}`, `(() => { const t = document.querySelector('[data-automation-proposal]').innerText; return ['Command', 'Before: npm test', 'Tries again after a failure: 1', 'Before: If it fails, back to Fix', 'If it fails, stop', 'Removed step'].every((s) => t.includes(s)); })()`);
      await check(`the command change fits ${at}`, fits);
      await shot(`command-${at}`);
      await load(theme, 'fix');
      await check(`a suggested fix shows before and after ${at}`, `${untouched} && document.querySelector('[data-automation-proposal]').innerText.includes('Before: python3 invoice.py send') && !document.querySelector('[data-proposal-field="yes"]')`);
      await check(`the fix fits ${at}`, fits);
      await shot(`fix-1-open-${at}`);
      await click('[data-proposal-yes]');
      await check(`a kept fix says it is still paused ${at}`, `${state('kept')} && document.querySelector('[data-automation-proposal]').innerText.includes('still paused') && !('enabled' in proposalFixture.updated[0].patch)`);
      await shot(`fix-2-kept-${at}`);
      await load(theme, 'unasked');
      await check(`a change that stops asking says so ${at}`, `document.querySelector('[data-proposal-field="yes"]').innerText.includes('Ask me')`);
      await shot(`unasked-${at}`);
    }
  } catch (e) { report.errors.push(String(e.stack || e)); await shot('failed').catch(() => {}); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks.length, failed: report.checks.filter(c => !c.value).map(c => c.name), errors: report.errors }, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
