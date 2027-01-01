// The secure run card (#5914): the real ChatPane in a hidden, off-screen,
// non-focusable window with the network blocked. Launch with
//   NEKKO_LAYOUT_FIXTURE=secure-run-card-fixture.tsx NEKKO_LAYOUT_SANDBOX=secure-run-card-sandbox.cjs
//   node apps/desktop/scripts/layout-evidence-integration.cjs
// NEKKO_SECRET_BASELINE=1 (with NEKKO_TEST_SOURCE=<main checkout>) records the
// same reply on the unchanged renderer without asserting.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Launch with layout-evidence-integration.cjs');
useProfile(app, out);
const baseline = process.env.NEKKO_SECRET_BASELINE === '1';
const VALUE = 'sk_fixture_0123456789abcdef';
// Shaped like a downloaded .p8 key; not a real one.
const KEY = ['-----BEGIN PRIVATE KEY-----', 'ZmFrZWtleWxpbmVvbmVmb3J0aGVmaXh0dXJlMDE', 'ZmFrZWtleWxpbmV0d29mb3J0aGVmaXh0dXJlMDI', '-----END PRIVATE KEY-----'].join('\n');
const report = { captures: [], checks: [], errors: [] };
// JSON for splicing into executeJavaScript, with script-breaking characters escaped.
const js = v => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ title: 'Nekko secure run card verification (isolated)', width: 1100, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } });
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const check = async (name, expression) => { const value = await run(expression); report.checks.push({ name, value }); if (!baseline && !value) throw Error(name); };
  const frames = [];
  const keyFrames = [];
  const shot = async name => { win.webContents.invalidate(); await win.capturePage(undefined, { stayHidden: true }); await sleep(120); const png = (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG(); fs.writeFileSync(path.join(out, name + '.png'), png); report.captures.push(name + '.png'); return png; };
  const cdp = async (method, params) => { if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3'); return win.webContents.debugger.sendCommand(method, params); };
  const point = async selector => run(`(() => { const e = document.querySelector(${js(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  const click = async selector => {
    const p = await point(selector);
    if (!p) throw Error(`Missing ${selector}`);
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...p });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...p });
    await sleep(150);
  };
  const load = async (theme, card) => {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture && !!window.secureRunFixture')); i++) await sleep(100);
    await sleep(300);
    await run(`document.documentElement.dataset.theme=${js(theme)}`);
    await run(`secureRunFixture.show(${js(card)})`);
    await sleep(900);
  };
  const state = s => `!!document.querySelector('[data-secure-run="${s}"]')`;
  const fits = `(() => { const r = document.querySelector('[data-secure-run]').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`;
  // A real DOM file drop, built here: the run never opens a file dialog or reads the disk.
  const dropKey = kind => run(`(() => { const d = new DataTransfer(); d.items.add(new File([${js(KEY)}], 'AuthKey_7K2Q9XM4RT.p8')); document.querySelector('[data-secure-run-file]').dispatchEvent(new DragEvent(${js(kind)}, { dataTransfer: d, bubbles: true, cancelable: true })); })()`);
  try {
    for (const width of [1100, 390]) for (const theme of ['dark', 'light']) {
      const at = `${width}-${theme}`;
      const film = width === 1100 && theme === 'dark';
      const frame = async () => { if (film) frames.push(await shot(`frame-${frames.length}`)); };
      const keyFrame = async () => { if (film) keyFrames.push(await shot(`frame-key-${keyFrames.length}`)); };
      win.setContentSize(width, 900);
      await load(theme, 'push');
      await shot(`push-1-open-${at}`);
      if (baseline) {
        for (const [card, name] of [['stripe', 'stripe-save'], ['deploy', 'deploy-1-needs'], ['refused', 'refused-1-ask']]) { await load(theme, card); await shot(`${name}-${at}`); }
        continue;
      }
      await frame();
      await check(`the card is a form ${at}`, state('open'));
      await check(`Run waits for the values ${at}`, `document.querySelector('[data-secure-run-go]').disabled`);
      await check(`the whole command is shown ${at}`, `(() => { const t = document.querySelector('[data-secure-run-command]').innerText; return t.includes('fly secrets import -a nekko-agent-relay') && t.includes('APNS_TEAM_ID='); })()`);
      await check(`open card fits ${at}`, fits);
      await dropKey('dragover');
      await sleep(150);
      await shot(`push-2-over-${at}`);
      await frame();
      await dropKey('drop');
      await sleep(300);
      await check(`the key ID comes from the file name ${at}`, `document.querySelector('[data-secure-run-text="APNS_KEY_ID"]').value === '7K2Q9XM4RT'`);
      await check(`the key is not on screen ${at}`, `!document.body.innerHTML.includes('ZmFrZWtl')`);
      await frame();
      await click('[data-secure-run-text="APNS_TEAM_ID"]');
      await cdp('Input.insertText', { text: 'A1B2C3D4E5' });
      await sleep(150);
      await shot(`push-3-filled-${at}`);
      await frame();
      await check(`filled card fits ${at}`, fits);
      await run(`document.querySelector('[data-secure-run-go]').scrollIntoView({ block: 'center' })`);
      await sleep(200);
      await click('[data-secure-run-go]');
      await sleep(300);
      await check(`it runs ${at}`, state('running'));
      await shot(`push-4-running-${at}`);
      await frame();
      await check(`the engine got the exact file once ${at}`, `secureRunFixture.given.length === 1 && JSON.stringify(secureRunFixture.given[0]).includes(btoa(${js(KEY)}))`);
      await run(`secureRunFixture.finish({ status: 'failed', exitCode: 1, output: 'Error: Could not find App "nekko-agent-relay"', kept: { APNS_KEY_P8: { fileName: 'AuthKey_7K2Q9XM4RT.p8' }, APNS_KEY_ID: {}, APNS_TEAM_ID: {} } })`);
      await sleep(900);
      await check(`a failure keeps the values ${at}`, `${state('failed')} && !document.querySelector('[data-secure-run-go]').disabled`);
      await check(`a failure tells the agent nothing ${at}`, 'secureRunFixture.told === 0 && secureRunFixture.sent.length === 0');
      await check(`failed card fits ${at}`, fits);
      await shot(`push-5-failed-${at}`);
      await frame();
      await run(`document.querySelector('[data-secure-run-go]').scrollIntoView({ block: 'center' })`);
      await sleep(200);
      await click('[data-secure-run-go]');
      await sleep(300);
      await run(`secureRunFixture.finish({ status: 'worked', output: 'Secrets are staged for the first deployment', files: [{ field: 'APNS_KEY_P8', fileName: 'AuthKey_7K2Q9XM4RT.p8', trashed: false }] })`);
      await sleep(1200);
      await check(`it worked ${at}`, state('worked'));
      await check(`the agent hears one line ${at}`, `secureRunFixture.sent.length === 1 && secureRunFixture.sent[0].includes('Ran: Set up iPhone push notifications. It worked.')`);
      await check(`no trace of the key ${at}`, `!document.body.innerHTML.includes('ZmFrZWtl')`);
      await check(`the engine was told where the file is ${at}`, `secureRunFixture.given[0].APNS_KEY_P8.path === '/Users/me/Downloads/AuthKey_7K2Q9XM4RT.p8'`);
      await check(`nothing is moved without a click ${at}`, `secureRunFixture.trashed.length === 0 && !!document.querySelector('[data-secure-run-trash="offer"] button')`);
      await shot(`push-6-worked-${at}`);
      await frame();
      await run(`secureRunFixture.trashAnswer = { error: 'It has changed since the run, so it was left where it is.' }`);
      await click('[data-secure-run-trash] button');
      await sleep(200);
      await check(`a file left alone says why ${at}`, `document.querySelector('[data-secure-run-trash="offer"]').innerText.includes('It has changed since the run')`);
      await shot(`push-7-not-moved-${at}`);
      await run(`secureRunFixture.trashAnswer = { trashed: true, error: null }`);
      await click('[data-secure-run-trash] button');
      await sleep(200);
      await check(`the file is in the Trash ${at}`, `document.querySelector('[data-secure-run-trash="done"]').innerText.includes('is in the Trash.') && !document.querySelector('[data-secure-run-trash] button')`);
      await check(`trash rows fit ${at}`, fits);
      await shot(`push-8-trashed-${at}`);
      await frame();
      await load(theme, 'refused');
      await check(`a refused card gives the reason ${at}`, `document.querySelector('[data-secure-run="refused"]').innerText.includes('part of the command itself') && !document.querySelector('[data-secure-run-fix]')`);
      await sleep(3000);
      await shot(`refused-1-ask-${at}`);
      await check(`refused card fits ${at}`, fits);
      await click('[data-secure-run-fix]');
      await check(`the agent hears why ${at}`, `secureRunFixture.sent.length === 1 && secureRunFixture.sent[0].startsWith("The key form can't run: OPENAI_API_KEY is part of")`);
      await check(`it is asked once ${at}`, `!document.querySelector('[data-secure-run-fix]')`);
      await load(theme, 'marksRaw');
      await shot(`marks-1-written-${at}`);
      await check(`wrong marks alone draw no form ${at}`, `!document.querySelector('[data-secure-run]')`);
      await load(theme, 'marks');
      await shot(`marks-2-saved-${at}`);
      await check(`put right, it is a form ${at}`, state('open'));
      await load(theme, 'fixed');
      await shot(`refused-2-fixed-${at}`);
      await check(`the next card can be filled in ${at}`, `${state('open')} && !!document.querySelector('[data-secure-run="refused"]')`);
      await load(theme, 'stripe');
      await click('[data-secure-run] input');
      await cdp('Input.insertText', { text: VALUE });
      await sleep(150);
      await shot(`stripe-typed-${at}`);
      await check(`the host is named ${at}`, `document.querySelector('[data-secure-run-host]').innerText.includes('api.stripe.com')`);
      await check(`a typed secret is masked ${at}`, `document.querySelector('[data-secure-run] input').type === 'password' && !document.body.innerText.includes(${js(VALUE)})`);
      await check(`secret card fits ${at}`, fits);
      await check(`saving is off until ticked ${at}`, `!document.querySelector('[data-secure-run-save]').checked`);
      await click('[data-secure-run-save]');
      await shot(`stripe-save-${at}`);
      await keyFrame();
      await click('[data-secure-run-go]');
      await sleep(300);
      await check(`the tick reaches the engine ${at}`, `JSON.stringify(secureRunFixture.saves) === '[["STRIPE_KEY"]]'`);
      await run(`secureRunFixture.finish({ status: 'worked', output: '{ "object": "balance" }', saved: [{ label: 'Stripe secret key' }] })`);
      await sleep(1000);
      await shot(`stripe-saved-${at}`);
      await keyFrame();
      await check(`it says the key was saved ${at}`, `document.querySelector('[data-secure-run-saved]').innerText.includes('was saved to Hypergate')`);
      await load(theme, 'deploy');
      await shot(`deploy-1-needs-${at}`);
      await keyFrame();
      await check(`a key that is not allowed keeps Run off ${at}`, `document.querySelector('[data-secure-run-go]').disabled`);
      await check(`key rows fit ${at}`, fits);
      await click('[data-secure-run-key="ask"] button');
      await check(`Allow asks for that key ${at}`, `secureRunFixture.asked.join() === 'fly'`);
      await run(`secureRunFixture.keys = secureRunFixture.keys.map(k => ({ ...k, state: 'ready' }))`);
      await sleep(3400);
      await check(`Run turns on once it is allowed ${at}`, `!document.querySelector('[data-secure-run-go]').disabled && !document.querySelector('[data-secure-run-key="ask"]')`);
      await shot(`deploy-2-ready-${at}`);
      await keyFrame();
    }
    if (frames.length) {
      require('./evidence-gif.cjs')(path.join(out, 'secure-run-card.gif'), frames, 120);
      report.captures.push('secure-run-card.gif');
      require('./evidence-gif.cjs')(path.join(out, 'secure-run-hypergate.gif'), keyFrames, 200);
      report.captures.push('secure-run-hypergate.gif');
    }
  } catch (e) { report.errors.push(String(e.stack || e)); }
  for (const f of fs.readdirSync(out)) if (/^frame-(key-)?\d+\.png$/.test(f)) fs.rmSync(path.join(out, f));
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks.length, failed: report.checks.filter(c => !c.value).map(c => c.name), errors: report.errors }, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
