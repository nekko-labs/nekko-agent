// Synthetic renderer-only evidence for the Load settings engine picker on a
// safetensors (AirLLM) model. No host, user profile, OS input or network. The
// window is hidden, non-focusable and never shown.
// Run: NEKKO_FIXTURE=airllm-engine node apps/desktop/scripts/model-tuning-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch with NEKKO_FIXTURE=airllm-engine model-tuning-integration.cjs');
const dir = path.join(out, process.env.NEKKO_TEST_REVISION ? 'before' : 'after');
fs.mkdirSync(dir, { recursive: true });
const profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const js = v => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  const report = { checks: [], errors: [], captures: [], blockedNetwork: [], bounds: null };
  session.defaultSession.webRequest.onBeforeRequest((r, done) => {
    const cancel = !/^(file:|data:|blob:)/.test(r.url);
    if (cancel) report.blockedNetwork.push(r.url);
    done({ cancel });
  });
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  let width = 820;
  const win = new BrowserWindow({ width, height: 1100, useContentSize: true, show: false, focusable: false, skipTaskbar: true, title: 'Isolated engine picker verification', webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const check = async (name, source) => { report.checks.push({ name, passed: !!await run(source) }); };
  const click = async selector => { const ok = await run(`(()=>{const e=document.querySelector(${js(selector)});if(!e)return false;e.click();return true})()`); if (!ok) report.errors.push('Missing ' + selector); await sleep(500); };
  const theme = async t => { await run(`document.documentElement.dataset.theme=${js(t)}`); await sleep(200); };
  const reset = async opts => { await run(`integration.reset(${js(opts)})`); await sleep(800); };
  const size = async (w, h) => { width = w; win.setContentSize(w, h); await sleep(500); };
  const capture = async (name, height = 1100) => {
    win.setContentSize(width, height); await sleep(400);
    const image = await win.capturePage(undefined, { stayHidden: true, stayAwake: false });
    if (image.isEmpty()) throw Error('Empty capture: ' + name);
    const file = path.join(dir, name + '.png');
    fs.writeFileSync(file, image.toPNG()); report.captures.push({ file, size: image.getSize() });
  };
  try {
    await win.loadFile(path.join(out, 'index.html')); await sleep(1000);
    // Stills only: a hidden window can leave an opacity entrance unpainted at its first frame, so captures show end states.
    await run(`document.head.insertAdjacentHTML('beforeend','<style id="no-anim">*{animation:none!important}</style>')`);
    for (const t of ['light', 'dark']) {
      await theme(t); await size(820, 1100); await reset({ backend: 'cuda' });
      await capture(`${t}-load-settings`, 760);
      await click('[data-engine-trigger]');
      await capture(`${t}-picker-open`, 760);
      await click('[data-engine-picker] [data-engine-info="airllm"]');
      await capture(`${t}-picker-and-compare`, 1100);
    }
    await check('picker lists three engines, AirLLM selected, the others disabled', `(()=>{const o=[...document.querySelectorAll('[data-engine-picker] [role="option"]')];return o.length===3&&o[2].getAttribute('aria-selected')==='true'&&o[0].getAttribute('aria-disabled')==='true'&&o[1].getAttribute('aria-disabled')==='true'})()`);
    await check('info kept the list open and opened the comparison on AirLLM', `!!document.querySelector('[data-engine-picker] [data-engine-column="airllm"][aria-current="true"]')`);
    await check('safetensors drops llama.cpp rows', `(()=>{const t=document.querySelector('[data-engine-load-drawer]').innerText;return !t.includes('Run on')&&!t.includes('More controls')&&t.includes('seconds to minutes per token')})()`);
    await check('Compression offered on an NVIDIA build', `!!document.querySelector('[data-compression="4bit"]')`);
    await click('[data-compression="4bit"]');
    await check('picking 4-bit saves it to the preset', `integration.saves().at(-1)?.preset.airllmCompression==='4bit'`);
    await theme('light'); await size(390, 1100); await reset({ backend: 'cuda', width: 390 });
    await capture('light-narrow-390-load-settings', 900);
    await click('[data-engine-trigger]');
    await click('[data-engine-picker] [data-engine-info="airllm"]');
    await capture('light-narrow-390-picker-and-compare', 1100);
    await check('no horizontal scroll at 390px', 'document.documentElement.scrollWidth<=390');
    await size(820, 1100); await reset({ backend: 'metal' });
    await check('no Compression row on a Mac', `!document.querySelector('[data-compression]')`);
    await click('[data-engine-row] > div [data-engine-info="airllm"]');
    await capture('light-mac-inline-compare', 1100);
    await check('info beside the value compares in place without opening the list', `!document.querySelector('[data-engine-picker]')&&!!document.querySelector('[data-engine-row] [data-engine-compare]')`);
    report.bounds = win.getBounds();
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks, errors: report.errors, blocked: report.blockedNetwork.length, bounds: report.bounds, visible: win.isVisible() }, null, 1));
  app.exit(report.errors.length || report.checks.some(c => !c.passed) ? 1 : 0);
});
