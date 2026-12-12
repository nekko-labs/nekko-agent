// Run via composer-stop-recovery-fixture-runner.cjs.
const { app, BrowserWindow, screen, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run via composer-stop-recovery-fixture-runner.cjs');
const profile = fs.mkdtempSync(path.join(out, 'profile-'));
app.setName('Composer recovery evidence sandbox');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const writeGif = require('./evidence-gif.cjs');
const baseline = process.env.NEKKO_COMPOSER_RECOVERY_BASELINE === '1';
const source = process.env.NEKKO_TEST_SOURCE || process.cwd();
const git = (...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim();
const report = { source, revision: git('rev-parse', 'HEAD'), rendererDiff: git('diff', 'HEAD', '--stat', '--', 'apps/desktop/src/renderer'), baseline, electron: process.versions.electron, os: `${os.platform()} ${os.release()}`, viewport: [1200, 800], background: [], scenarios: {}, assertions: [], captures: [], errors: [], warnings: [], failures: [] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function check(name, pass) {
  report.assertions.push({ name, pass: !!pass });
  if (!pass) report.failures.push(name);
}
async function waitFor(fn, label) {
  for (let i = 0; i < 100; i++) {
    const value = await fn();
    if (value) return value;
    await sleep(50);
  }
  throw Error(`Timed out waiting for ${label}`);
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const displays = screen.getAllDisplays().map(d => d.bounds);
  const win = new BrowserWindow({ width: 1200, height: 800, useContentSize: true, x: Math.min(...displays.map(d => d.x)) - 10000, y: Math.min(...displays.map(d => d.y)) - 10000, show: false, focusable: false, skipTaskbar: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('show', () => report.failures.push('Window was shown'));
  win.on('focus', () => report.failures.push('Window took focus'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('console-message', e => {
    if (e.level === 'error') report.errors.push(e.message);
    if (e.level === 'warning') report.warnings.push(e.message);
  });
  const run = s => win.webContents.executeJavaScript(s);
  const observe = () => run(`(() => {
    const row = document.querySelector('[data-archive-row="' + recoveryFixture.id + '"]');
    const buttons = Array.from(document.querySelectorAll('button')).filter(e => e.getBoundingClientRect().width && e.getBoundingClientRect().height && !e.closest('[inert],[aria-hidden="true"]'));
    const controls = buttons.map(e => ({ name: e.getAttribute('aria-label') || e.textContent.trim(), aria: e.getAttribute('aria-label'), enabled: !e.disabled, action: e.getAttribute('data-composer-action') })).filter(e => e.action || /^(Stop|Add to queue|Send|Send now|Interrupt and send now)$/.test(e.name));
    const field = document.querySelector('.composer-editing-body textarea, .composer-editing-body [role="combobox"]');
    const queueRow = [...document.querySelectorAll('.collapse-wrap:not(.collapsed)')].find(el => el.textContent.includes(recoveryFixture.queued));
    return { busy: !!row?.querySelector('[aria-label="Working"]'), row: row?.innerText, draft: field?.value ?? field?.textContent, controls, queue: queueRow?.innerText, queueBox: queueRow && { ...queueRow.getBoundingClientRect().toJSON(), opacity: getComputedStyle(queueRow).opacity, gridRows: getComputedStyle(queueRow).gridTemplateRows }, theme: document.documentElement.dataset.theme, viewport: [innerWidth, innerHeight, devicePixelRatio], dialogs: [...document.querySelectorAll('[role="dialog"]')].map(e => e.textContent), ...recoveryFixture.state() };
  })()`);
  // One fixed script per button, so no script is built from a value.
  const CLICK = {
    'Stop': `(() => { const b = Array.from(document.querySelectorAll('button')).find(e => (e.getAttribute('aria-label') || e.textContent.trim()) === 'Stop' && !e.disabled && e.getBoundingClientRect().width && e.getBoundingClientRect().height && !e.closest('[inert],[aria-hidden="true"]')); if (!b) return false; b.click(); return true; })()`,
    'Send now': `(() => { const b = Array.from(document.querySelectorAll('button')).find(e => (e.getAttribute('aria-label') || e.textContent.trim()) === 'Send now' && !e.disabled && e.getBoundingClientRect().width && e.getBoundingClientRect().height && !e.closest('[inert],[aria-hidden="true"]')); if (!b) return false; b.click(); return true; })()`,
    'Send': `(() => { const b = Array.from(document.querySelectorAll('button')).find(e => (e.getAttribute('aria-label') || e.textContent.trim()) === 'Send' && !e.disabled && e.getBoundingClientRect().width && e.getBoundingClientRect().height && !e.closest('[inert],[aria-hidden="true"]')); if (!b) return false; b.click(); return true; })()`,
    'Add to queue': `(() => { const b = Array.from(document.querySelectorAll('button')).find(e => (e.getAttribute('aria-label') || e.textContent.trim()) === 'Add to queue' && !e.disabled && e.getBoundingClientRect().width && e.getBoundingClientRect().height && !e.closest('[inert],[aria-hidden="true"]')); if (!b) return false; b.click(); return true; })()`,
  };
  const click = name => run(CLICK[name]);
  function assertHidden(point) {
    const bounds = win.getBounds();
    const overlap = displays.some(d => bounds.x < d.x + d.width && bounds.x + bounds.width > d.x && bounds.y < d.y + d.height && bounds.y + bounds.height > d.y);
    const state = { point, visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable(), bounds, displays, overlap };
    report.background.push(state);
    if (state.visible || state.focused || state.focusable || overlap) throw Error(`Unsafe window state at ${point}`);
  }
  async function shot(name) {
    assertHidden(name);
    const image = await win.capturePage(undefined, { stayHidden: true });
    const size = image.getSize();
    if (image.isEmpty() || size.width !== 1200 || size.height !== 800) throw Error(`Unexpected capture size: ${JSON.stringify(size)}`);
    fs.writeFileSync(path.join(out, name + '.png'), image.toPNG());
    report.captures.push(name + '.png');
  }
  async function mount(busy) {
    await win.webContents.session.clearStorageData();
    await win.loadFile(path.join(out, 'index.html'));
    await waitFor(() => run('!!window.recoveryFixture'), 'fixture');
    await run(`recoveryFixture.mount(${busy})`);
    await waitFor(async () => { const s = await observe(); return s.row && s.queue && s.draft && s.runningReads > 0 && (!busy || s.busy); }, busy ? 'running Sessions row and seeded composer' : 'idle Sessions row and seeded composer');
    await run('document.fonts.ready.then(() => true)');
    // An unfocused App pauses queue-rise on its transparent first keyframe.
    // Settle that one animation to its normal end state without changing app focus or CSS.
    await run(`document.getAnimations().filter(a => a.animationName === 'queue-rise').forEach(a => a.finish())`);
    await sleep(450);
    return observe();
  }
  const has = (s, name, aria = false) => s.controls.some(c => c.name === name && c.enabled && (!aria || c.aria === name));
  const invocations = () => run('recoveryFixture.calls');
  try {
    assertHidden('created');
    check('baseline revision pinned', !baseline || report.revision.startsWith('098bf74a9') && !report.rendererDiff);
    const busy = report.scenarios.busy = { initial: await mount(true) };
    const idleSeed = await run('({ id: recoveryFixture.id, draft: recoveryFixture.draft, queued: recoveryFixture.queued })');
    const { id, draft, queued } = idleSeed;
    check('running engine only: working Sessions badge, no live run, seeded draft and one queued prompt', busy.initial.busy && busy.initial.running.includes(id) && !busy.initial.liveRun && busy.initial.draft === draft && busy.initial.queue?.includes(queued) && busy.initial.queue?.includes('Queued · 1') && busy.initial.queueBox?.height > 0 && busy.initial.queueBox.opacity === '1');
    check('baseline exposes only Send; after exposes aria Stop and Add to queue together', baseline ? has(busy.initial, 'Send', true) && !has(busy.initial, 'Stop') && !has(busy.initial, 'Add to queue') : has(busy.initial, 'Stop', true) && has(busy.initial, 'Add to queue', true));
    check('busy default theme and no blocking dialog', busy.initial.theme === 'dark' && busy.initial.dialogs.length === 0);
    await shot(`4656-${baseline ? 'before' : 'after'}-busy-draft`);
    const clickedDraft = await click(baseline ? 'Send' : 'Add to queue');
    check('click the busy draft action', clickedDraft);
    if (clickedDraft) {
      await waitFor(async () => (await invocations()).length > 0, 'busy draft bridge call');
      await waitFor(async () => { const s = await observe(); return s.queue?.includes('Queued · 2') && !s.draft; }, 'queued draft in the composer');
    }
    busy.calls = await invocations();
    check('busy draft only queues the exact text', JSON.stringify(busy.calls) === JSON.stringify([{ method: 'queuePrompt', args: [id, draft] }]));

    if (!baseline) {
      const stop = report.scenarios.stop = { initial: await mount(true) };
      const clickedStop = await click('Stop');
      check('click aria Stop while the draft is nonempty', clickedStop);
      if (clickedStop) await waitFor(async () => (await invocations()).length > 0, 'Stop bridge call');
      stop.calls = await invocations();
      stop.result = await observe();
      check('Stop only aborts this session and leaves draft and queue intact', JSON.stringify(stop.calls) === JSON.stringify([{ method: 'abortChat', args: [id] }]) && stop.result.draft === draft && stop.result.queue?.includes('Queued · 1'));
    }

    const idle = report.scenarios.idle = { initial: await mount(false) };
    check('idle engine, no live run, same draft and queue, no blocking dialog', idle.initial.running.length === 0 && !idle.initial.liveRun && idle.initial.draft === draft && idle.initial.queue?.includes(queued) && idle.initial.queue?.includes('Queued · 1') && idle.initial.theme === busy.initial.theme && idle.initial.dialogs.length === 0 && idle.initial.queueBox?.height > 0 && idle.initial.queueBox.opacity === '1');
    check('idle Send now is absent on baseline and enabled after; no interrupt wording', has(idle.initial, 'Send now') === !baseline && !has(idle.initial, 'Interrupt and send now'));
    await shot(`4656-${baseline ? 'before' : 'after'}-idle-queue`);
    // Record the queue's timed collapse with the same scripted action on both revisions.
    // The baseline has no target, so it stays still. Use actual capture timestamps.
    const frames = [];
    const captureFrame = async () => {
      assertHidden('motion');
      const image = await win.capturePage({ x: 0, y: 500, width: 1200, height: 300 }, { stayHidden: true });
      if (image.isEmpty() || image.getSize().height !== 300) throw Error('Missing or wrong-sized motion frame');
      frames.push({ at: performance.now(), png: image.toPNG() });
    };
    await captureFrame();
    await sleep(400);
    await run('recoveryFixture.hold(450)');
    const clickedIdle = await click('Send now');
    check('idle click finds Send now only after the change', clickedIdle === !baseline);
    for (let i = 0; i < 18; i++) { await captureFrame(); await sleep(65); }
    const motion = `4656-${baseline ? 'before' : 'after'}-idle-send-now.gif`;
    writeGif(path.join(out, motion), frames.map(f => f.png), frames.map((f, i) => i + 1 === frames.length ? 55 : Math.max(1, Math.round((frames[i + 1].at - f.at) / 10))));
    report.captures.push(motion);
    report.motionFrames = frames.length;
    if (!baseline) {
      if (clickedIdle) await waitFor(async () => !(await observe()).queue, 'sent queue row to disappear');
      idle.calls = await invocations();
      idle.result = await observe();
      const call = idle.calls[0];
      check('idle Send now routes one item to the fake bridge and preserves the draft', idle.calls.length === 1 && call?.method === 'sendQueuedPrompt' && call.args[0] === id && call.args[1] === 0 && call.args[2]?.providerId === 'fixture' && call.args[2]?.modelId === 'gpt-fixture' && idle.result.draft === draft && idle.result.hostQueue?.length === 0);
    } else {
      idle.calls = await invocations();
      check('idle baseline made no write with Send now absent', idle.calls.length === 0);
    }
  } catch (error) {
    report.failures.push(String(error.stack || error));
    try { report.lastObservation = await observe(); } catch (e) { report.errors.push(String(e)); }
  } finally {
    try { assertHidden('finish'); } catch (error) { report.failures.push(String(error)); }
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.failures.length || report.errors.length ? 1 : 0);
  }
}).catch(error => { console.error(error); app.exit(1); });
