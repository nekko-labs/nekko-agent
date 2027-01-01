// Fleet and Automations as one flow map (spec/automation/flow-map.md): the real
// pages in a hidden, off-screen, non-focusable window with the network blocked. Launch with
//   NEKKO_LAYOUT_FIXTURE=flow-map-fixture.tsx NEKKO_LAYOUT_SANDBOX=flow-map-sandbox.cjs
//   node apps/desktop/scripts/layout-evidence-integration.cjs
// NEKKO_FLOW_PART=1280-dark (or 1280-light, 390-dark, 390-light, rest, film) runs one part, so parts can run side by side.
// NEKKO_FLOW_PART=before with NEKKO_TEST_SOURCE=<base worktree> only takes the Allocation tab as it was.
// NEKKO_FLOW_FRAMES=1 also saves the frames of a short recording.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Launch with layout-evidence-integration.cjs');
useProfile(app, out);
/** What the fixture can be asked to show. */
const SHOW = {
  fleet: `void flow.show('fleet')`, workflows: `void flow.show('workflows')`, 'fleet big': `void flow.show('fleet', { big: true })`,
  'workflows few': `void flow.show('workflows', { few: true })`, 'workflows ci': `void flow.show('workflows', { ci: true })`,
};
const report = { captures: [], checks: [], errors: [] };
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ title: 'Nekko flow map verification (isolated)', width: 1280, height: 820, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } });
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const check = async (name, expression) => { const value = await run(expression); report.checks.push({ name, value: !!value }); if (!value) throw Error(name); };
  const picture = async () => (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG();
  const shot = async name => { win.webContents.invalidate(); await picture(); await sleep(120); fs.writeFileSync(path.join(out, name + '.png'), await picture()); report.captures.push(name + '.png'); };
  win.webContents.debugger.attach('1.3');
  const cdp = (method, params) => win.webContents.debugger.sendCommand(method, params);
  const press = async (selector, settle = 900) => {
    const { root } = await cdp('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (!nodeId) throw Error('Missing ' + selector);
    const [left, top, right, , , bottom] = (await cdp('DOM.getBoxModel', { nodeId })).model.border;
    const p = { x: Math.round(left + Math.min((right - left) / 2, 40)), y: Math.round(top + Math.min((bottom - top) / 2, 12)) };
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...p });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...p });
    await sleep(settle);
  };
  const say = async text => {
    await run(`document.querySelector('[data-flow-ask] input').focus()`);
    await cdp('Input.insertText', { text });
    for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
  };
  const load = async (width, theme, page, opts = {}) => {
    win.setContentSize(width, width < 720 ? 780 : 820);
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.flow')); i++) await sleep(100);
    await run(theme === 'light' ? `document.documentElement.dataset.theme='light'` : `document.documentElement.dataset.theme='dark'`);
    await run(SHOW[page + (opts.big ? ' big' : opts.few ? ' few' : opts.ci ? ' ci' : '')]);
    await sleep(700);
    // Fleet's introduction opens on the first visit.
    if (await run(`!!document.querySelector('.fleet-guide')`)) await press('[data-fleet-setup-open]', 500);
    await sleep(400);
  };
  const tags = `[...document.querySelectorAll('.flow-tag')].map((e) => e.innerText.trim()).join('|')`;
  const fits = `document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.flow-foot, .flow-filters-end')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; })`;
  const lit = n => `[...document.querySelectorAll('[data-flow-item]')].filter((e) => !e.closest('[data-dim]')).length === ${n}`;
  const saved = n => `flow.calls.filter((c) => c[0] === 'updateWorkflow').length === ${n}`;
  try {
    const part = process.env.NEKKO_FLOW_PART;
    for (const width of [1280, 390]) for (const theme of ['dark', 'light']) {
      const at = `${width}-${theme}`, wide = width > 720;
      if (part && part !== at) continue;
      await load(width, theme, 'fleet');
      await check(`every automation is on the map ${at}`, `document.querySelectorAll('[data-flow-item]').length >= 10`);
      await check(`an app stands on it once ${at}`, `document.querySelectorAll('[data-flow-app=gmail]').length === 1`);
      await check(`it fits ${at}`, fits);
      await shot(`fleet-1-all-${at}`);
      await press('[data-flow-app=gmail]');
      await check(`tapping an app tags the message box ${at}`, `${tags} === 'Gmail'`);
      await check(`and leaves the three that use it ${at}`, lit(3));
      await shot(`fleet-2-app-${at}`);
      await press('[data-flow-app=gmail]');
      await check(`tapping again takes it away ${at}`, `${tags} === ''`);
      await press('[data-flow-item="here/report"]');
      await check(`it opens in place and says where it stopped ${at}`, `document.querySelectorAll('[data-flow-stop]').length === 4 && document.querySelector('.flow-problem').innerText.includes('Check against the brief')`);
      await shot(`fleet-3-open-${at}`);
      await load(width, theme, 'workflows');
      await check(`Automations fits ${at}`, fits);
      await shot(`automations-1-all-${at}`);
      await load(width, theme, 'workflows', { few: true });
      await shot(`automations-8-few-${at}`);
      await load(width, theme, 'workflows', { ci: true });
      await shot(`automations-9-with-runner-${at}`);
      if (!wide) await run(`document.querySelector('[data-flow-item="here/ci:r1"]').scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await press('[data-flow-item="here/ci:r1"]');
      await check(`a CI runner opens to what it does ${at}`, `document.querySelectorAll('[data-flow-stop]').length === 4`);
      await shot(`automations-10-runner-${at}`);
      if (!wide) { await run(`document.querySelector('[data-flow-stop="t:job"]').scrollIntoView({ block: 'center', behavior: 'instant' })`); await sleep(200); }
      await press('[data-flow-stop="t:job"]');
      await check(`its first stop names the repositories it listens to ${at}`, `document.querySelector('[data-flow-full]').innerText.includes('studio/site')`);
      await shot(`automations-11-runner-listens-${at}`);
      await load(width, theme, 'workflows');
      await press('[data-flow-item="here/checks"]');
      await press('[data-flow-stop="t:checks-t0"]');
      await check(`a trigger names its repository ${at}`, `document.querySelector('[data-flow-full]').innerText.includes('studio/site')`);
      await shot(`automations-12-trigger-${at}`);
      await press('[data-flow-stop="t:checks-t0"]');
      await run(`document.querySelector('.flow-runs').scrollIntoView({ block: 'end' })`);
      await shot(`automations-13-history-${at}`);
      await load(width, theme, 'workflows');
      await press('[data-flow-item="here/prs"]');
      if (wide) {
        await check(`its steps stand beside each other ${at}`, `new Set([...document.querySelectorAll('[data-flow-stop]')].map((e) => Math.round(e.getBoundingClientRect().top))).size === 1`);
        await check(`every step is there in full ${at}`, `document.querySelectorAll('[data-flow-full]').length === 4`);
        await shot(`automations-5-every-step-${at}`);
      }
      await press('[data-flow-stop="s:read"]');
      await check(`a step says all it does and all it made, not through Kitt ${at}`, `(() => { const t = document.querySelector('[data-flow-full="s:read"]').innerText; return t.includes('Leave out what nobody has to act on') && t.includes('#198 is a draft.') && !document.querySelector('[data-flow-say]'); })()`);
      await shot(`automations-6-step-in-full-${at}`);
      if (wide) {
        await press('[data-flow-direction]');
        await check(`turned, they stand under each other ${at}`, `new Set([...document.querySelectorAll('[data-flow-stop]')].map((e) => Math.round(e.getBoundingClientRect().left))).size === 1`);
        await shot(`automations-7-top-to-bottom-${at}`);
        await press('[data-flow-direction]');
      }
      await load(width, theme, 'workflows');
      await press('[data-flow-item="here/bugs"]');
      await press('[data-flow-stop="s:is"]');
      await check(`a step is a tag too ${at}`, `${tags} === 'File new bug reports|Is it a bug?'`);
      await shot(`automations-2-step-${at}`);
      await load(width, theme, 'workflows');
      await press('[data-flow-item="here/report"]');
      await say('Weekdays at 10:00, and tell Slack when it is sent');
      await sleep(2200);
      await check(`a draft is drawn on the line ${at}`, `!!document.querySelector('[data-flow-stop][data-change=changed]') && !!document.querySelector('[data-flow-stop][data-change=new]')`);
      await check(`drawing it saves nothing ${at}`, saved(0));
      await check(`Keep is in reach ${at}`, `(() => { const r = document.querySelector('[data-proposal-yes]').getBoundingClientRect(), f = document.querySelector('.flow-ask').getBoundingClientRect(); return r.top > 0 && r.bottom <= f.top; })()`);
      await shot(`automations-3-draft-${at}`);
      await press('[data-proposal-yes]');
      await check(`one press saves it once ${at}`, saved(1));
      await check(`Kitt says what it is about ${at}`, `document.querySelector('[data-flow-about]').innerText.includes('Monthly report')`);
      await shot(`automations-4-kept-${at}`);
      await load(width, theme, 'fleet');
      await run(`[...document.querySelectorAll('[role=tab]')].find((e) => e.innerText === 'Allocation').click()`);
      await sleep(900);
      await check(`Allocation fits ${at}`, fits);
      await shot(`allocation-1-all-${at}`);
      await press('[data-flow-computer=laptop]');
      await check(`a computer's part opens beside it ${at}`, `!!document.querySelector('[data-fleet-allocation] select[aria-label="Travel laptop model"]')`);
      await shot(`allocation-2-computer-${at}`);
    }
    if (!part || part === 'rest') {
    await load(1280, 'dark', 'fleet', { big: true });
    await check('people with nothing to look at are folded', `document.querySelectorAll('[data-flow-fold]').length >= 8`);
    await shot('fleet-4-fifty-computers');
    }
    if (part === 'before') for (const width of [1280, 390]) {
      await load(width, 'dark', 'fleet');
      await run(`[...document.querySelectorAll('[role=tab]')].find((e) => e.innerText === 'Allocation').click()`);
      await sleep(900);
      await shot(`allocation-${width}`);
    }
    if (process.env.NEKKO_FLOW_FRAMES) {
      const dir = path.join(out, 'frames');
      fs.mkdirSync(dir, { recursive: true });
      await load(1280, 'dark', 'workflows');
      let n = 0;
      const film = async ms => { const end = Date.now() + ms; while (Date.now() < end) { const t = Date.now(); fs.writeFileSync(path.join(dir, `${String(n++).padStart(3, '0')}-${t}.png`), await picture()); await sleep(Math.max(0, 100 - (Date.now() - t))); } };
      await film(1200);
      await press('[data-flow-item="here/prs"]', 0); await film(1600);
      await press('[data-flow-stop="s:read"]', 0); await film(1600);
      await press('[data-flow-direction]', 0); await film(1600);
      await press('[data-flow-direction]', 0); await film(1000);
      await press('[data-flow-tag=open] button', 0); await film(1000);
      await press('[data-flow-item="here/report"]', 0); await film(2000);
      await say('Weekdays at 10:00, and tell Slack when it is sent'); await film(3200);
      await press('[data-proposal-yes]', 0); await film(1800);
    }
  } catch (e) { report.errors.push(String(e.stack || e)); await shot('failed').catch(() => {}); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks.length, failed: report.checks.filter(c => !c.value).map(c => c.name), errors: report.errors }, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
