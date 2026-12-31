// Walks every first visit as a new user (developer-settings-fixture.tsx), in a hidden,
// non-focusable window: each introduction shows once, closing it is remembered, also after
// a reload, and Settings > Developer > First visits brings it back. No network, nekkod or
// real data.
// NEKKO_FIRST_VISITS=meet, =replay or =restart runs that part only; unset runs all.
// Give each its own NEKKO_TEST_LABEL and they can run side by side.
// NEKKO_LAYOUT_FIXTURE=developer-settings-fixture.tsx NEKKO_LAYOUT_SANDBOX=first-visits-sandbox.cjs node scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const label = process.env.NEKKO_TEST_LABEL || 'head';
const GUIDED = ['library', 'plugins', 'skills', 'connectors', 'design', 'memory'];
const PAGES = [...GUIDED, 'fleet'];
const part = process.env.NEKKO_FIRST_VISITS || 'all';
const TOOLS = ['zones', 'dictation', 'image', 'video'];
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1200, height: 860, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [], failed: [], checks: {} };
  win.on('show', () => report.errors.push('Window became visible'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) report.checks.consoleErrors = [...(report.checks.consoleErrors || []), message.slice(0, 300)]; });
  const run = s => win.webContents.executeJavaScript(s, true);
  const until = async (expr, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await run(`!!(${expr})`)) return true; return false; };
  const check = (name, ok, detail) => { report.checks[name] = ok; if (!ok) report.failed.push(detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`); };
  const settle = () => run('document.getAnimations().forEach((a) => { try { if (a.effect.getComputedTiming().iterations !== Infinity) a.finish(); } catch {} })');
  const shot = async name => { await sleep(300); await settle(); win.webContents.invalidate(); await sleep(150); await win.capturePage(undefined, { stayHidden: true }); /* the first is a frame behind */ win.webContents.invalidate(); await sleep(250); const f = path.join(out, `${name}-${label}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };

  const guide = {
    ...Object.fromEntries(GUIDED.map(p => [p, `document.querySelector('[data-${p}-intro]')`])),
    fleet: "document.querySelector('[data-fleet-solo]')",
    zones: "document.querySelector('.zones-intro')",
    dictation: "document.querySelector('[data-voice-intro]')",
    image: "document.querySelector('.media-intro .media-art[data-kind=image]')",
    video: "document.querySelector('.media-intro .media-art[data-kind=video]')",
  };
  const view = p => (p === 'library' ? 'artifacts' : p);
  const go = async v => { await run(`window.developerFixture.go('${v}')`); await sleep(150); };
  const developer = async () => { await run("window.developerFixture.openSettings('dev-first-visits')"); if (!(await until("document.querySelector('[data-first-visit=fleet]')"))) throw Error('First visits is not on the page'); await sleep(200); };
  const row = id => `document.querySelector('[data-first-visit=${id}]')`;
  const states = () => run("Object.fromEntries([...document.querySelectorAll('[data-first-visit]')].map(r => [r.dataset.firstVisit, r.querySelector('span.text-2xs').textContent]))");
  const press = async expr => { if (!(await until(expr))) throw Error(`Nothing to press: ${expr}`); await run(`(${expr}).click()`); await sleep(200); };
  const button = (root, text) => `[...${root}.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
  const resetAll = () => press(button("document.querySelector('#dev-first-visits')", 'Reset all'));
  const flags = () => run("window.developerFixture.settings.experimental");

  // How someone meets each one, and how they close it.
  const meet = async p => {
    if (PAGES.includes(p)) return go(view(p));
    await go('command');
    if (p === 'image' || p === 'video') return run(`window.developerFixture.openChat('${p === 'image' ? 'photo' : 'video'}')`);
    if (p === 'dictation') { await run("window.developerFixture.openChat('earlier')"); return press("document.querySelector('[aria-label=\"Start listening\"]')"); }
    await until("document.querySelector('.command-wall-layout')");
    // Multi-agent's own shortcut (Ctrl/Cmd+Shift+2).
    return run("window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', ctrlKey: true, metaKey: false, shiftKey: true, bubbles: true, cancelable: true }))");
  };
  const close = p => press({
    fleet: button("document.querySelector('[data-fleet-setup]')", 'Skip for now'),
    zones: "document.querySelector('.zones-intro [aria-label=Close]')",
    dictation: button("document.querySelector('[data-voice-intro]').parentElement", 'Not now'),
    // Both chats can be side by side, each with its own dialog.
    image: `${guide.image}?.closest('.media-intro').querySelector('.media-intro-cta')`, video: `${guide.video}?.closest('.media-intro').querySelector('.media-intro-cta')`,
  }[p] || `${guide[p]}.querySelector('.btn-primary')`);
  // On screen with nothing over it, not just in the page.
  const onTop = expr => `(() => { const el = ${expr}; if (!el) return false; const b = el.getBoundingClientRect(); const x = b.left + b.width / 2, y = Math.min(b.top + b.height / 2, innerHeight - 1); const hit = document.elementFromPoint(x, y); return b.width > 100 && !!hit && (el.contains(hit) || hit.contains(el)) && hit !== document.body && hit !== document.documentElement; })()`;
  const shows = async (p, name) => { const there = await until(guide[p]); check(`${p}: ${name}`, there && await until(onTop(guide[p]))); return there; };
  const quiet = async (p, name) => { await sleep(500); check(`${p}: ${name}`, !(await run(`!!${guide[p]}`))); };
  const ready = async () => {
    if (!(await until("document.querySelector('.titlebar-heading') && window.developerFixture", 15000))) throw Error('The app did not start');
    await sleep(600);
  };
  const turnOn = async () => {
    await developer();
    for (const name of ['Design board', 'Memory', 'Fleet']) {
      const expr = `[...document.querySelectorAll('#experimental [role=switch]')].find(b => b.getAttribute('aria-label') === '${name}' || (b.getAttribute('aria-label') || '').startsWith('${name}'))`;
      if (!(await until(expr))) throw Error(`No ${name} switch`);
      if (await run(`${expr}.getAttribute('aria-checked') !== 'true'`)) await press(expr);
    }
  };

  try {
    await win.loadFile(path.join(out, 'index.html'));
    await ready();
    // A profile left by an earlier run is not a new user.
    await run('localStorage.clear()');
    win.webContents.reload(); await sleep(500); await ready();
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

    await developer();
    check('hidden pages say to turn them on', await run(`['design', 'memory', 'fleet'].every(id => document.querySelector('[data-first-visit=' + id + '] button').disabled && document.querySelector('[data-first-visit=' + id + ']').textContent.includes('Experimental'))`));
    await turnOn();
    report.checks.flags = await flags();
    await developer();
    let s = await states();
    check('a new user has seen nothing', Object.values(s).every(v => v === 'Not seen yet'), s);
    check('nothing to reset yet', await run(`${button("document.querySelector('#dev-first-visits')", 'Reset all')}.disabled`));

    if (part === 'all' || part === 'meet') {
    // 1. The real first visit, closed, then a second visit.
    for (const p of [...PAGES, ...TOOLS]) {
      await meet(p);
      if (await shows(p, 'shows on the first visit')) { await shot(`visit-${p}`); await close(p); await quiet(p, 'closes'); }
      await go('settings');
      await meet(p); await quiet(p, 'stays away on the second visit');
      if (p === 'dictation') await go('settings');
    }
    await developer();
    s = await states();
    check('all marked seen', Object.values(s).every(v => v === 'Seen'), s);
    await shot('page-seen');

    // 2. Reset all, with Undo.
    await resetAll();
    s = await states();
    check('Reset all forgets them', Object.values(s).every(v => v === 'Not seen yet'), s);
    await press("[...document.querySelectorAll('[data-toast-action]')].at(-1)");
    await sleep(300);
    s = await states();
    check('Undo puts them back', Object.values(s).every(v => v === 'Seen'), s);
    await resetAll();
    for (const p of [...PAGES, ...TOOLS]) { await meet(p); if (await shows(p, 'shows again after Reset all')) await close(p); }

    }
    // The other parts start from everything seen, without checking it again.
    if (part === 'replay' || part === 'restart') for (const p of part === 'replay' ? [...PAGES, ...TOOLS] : PAGES) { await meet(p); if (await until(guide[p])) await close(p); }

    if (part === 'all' || part === 'replay') {
    // 3. Replay and Reset, one at a time.
    for (const p of PAGES) { await developer(); await press(`${row(p)}.querySelector('button')`); if (await shows(p, 'Replay opens it')) await close(p); }
    for (const p of TOOLS) { await developer(); await press(`${row(p)}.querySelector('button')`); s = await states(); check(`${p}: Reset is alone`, Object.entries(s).every(([id, v]) => v === (id === p ? 'Not seen yet' : 'Seen')), s); await meet(p); if (await shows(p, 'shows after its Reset')) await close(p); }
    await developer();
    await press("document.querySelector('[aria-label=\"Replay Models\"]')");
    check('models: Replay opens the guided start', await until("document.querySelector('[data-first-local-model=choose]')"));
    await shot('visit-models');
    await press("document.querySelector('.dev-state-pill')");
    // Not simulated: with a model the whole page shows, with none the guided start does.
    const guided = "document.querySelector('[data-first-local-model=choose]')";
    await go('settings'); await go('models'); await sleep(600);
    check('models: no guided start once a model is installed', !(await run(`!!${guided}`)));
    await run('window.__models = window.nekko.engineModels; window.nekko.engineModels = async () => []; 0');
    await go('settings'); await go('models');
    check('models: the guided start greets someone with no model', await until(guided));
    await run('window.nekko.engineModels = window.__models; 0');

    }
    if (part === 'all' || part === 'restart') {
    // 4. A restart: seen stays seen, and a reset survives it, Fleet with computers set up included.
    // (The fixture's settings file lives in the page, so only what the browser keeps is asked here.)
    win.webContents.reload(); await sleep(500); await ready(); await turnOn();
    for (const p of PAGES) { await meet(p); await quiet(p, 'stays away after a restart'); }
    await run("(() => { const f = JSON.parse(localStorage.getItem('fleet:default')); f.hosts = { here: { model: 'm', tier: 'Standard', dedicated: false } }; localStorage.setItem('fleet:default', JSON.stringify(f)); })()");
    win.webContents.reload(); await sleep(500); await ready(); await turnOn();
    await developer(); await resetAll();
    win.webContents.reload(); await sleep(500); await ready(); await turnOn();
    for (const p of PAGES) { await meet(p); await shows(p, 'shows after a reset and a restart'); }

    }

    // 5. Narrow window, the page itself.
    win.setContentSize(375, 800); await developer(); await sleep(300);
    check('nothing runs off a narrow window', await run("document.querySelector('#dev-first-visits').clientWidth > 200 && document.querySelector('#dev-first-visits').scrollWidth <= document.querySelector('#dev-first-visits').clientWidth + 1"));
    await shot('page-narrow');
    if (win.isVisible() || win.isFocused()) report.errors.push('visible or focused');
  } catch (e) { report.errors.push(String(e.stack || e)); await shot('stopped').catch(() => {}); }
  finally {
    report.success = !report.errors.length && !report.failed.length;
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2)); win.destroy(); app.exit(report.success ? 0 : 1);
  }
});
