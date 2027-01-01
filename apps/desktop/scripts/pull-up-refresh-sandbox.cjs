// Pull a chat up past its end to refresh it: the real ChatPane, real wheel events, synthetic records, a hidden
// window, no host or network access. Run through layout-evidence-integration.cjs. NEKKO_PULL_FILM=1 also saves
// the frames of one act, with their times in film.json (NEKKO_PULL_FROM starts it that far above the end, NEKKO_PULL_MS is how long it pushes).
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Run through layout-evidence-integration.cjs');
useProfile(app, out, { sessionData: true });
app.whenReady().then(async () => {
  isolate(session);
  const report = { checks: [], errors: [] };
  let win;
  const open = async (width, height) => {
    const last = win;
    win = new BrowserWindow({ width, height, useContentSize: true, show: false, paintWhenInitiallyHidden: true, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
    win.on('focus', () => report.errors.push('Fixture took focus'));
    win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
    last?.destroy();
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1800);
  };
  // A window that was never shown can stop making frames, and sent wheel events wait for one.
  setInterval(() => { if (win && !win.isDestroyed()) win.webContents.invalidate(); }, 16);
  const run = source => win.webContents.executeJavaScript(source, true);
  const check = (name, ok, saw) => { report.checks.push({ name, passed: !!ok, ...(ok ? {} : { saw }) }); };
  /** How many colours the strip over the message box shows beside Nekko, where the spinner comes up: something is drawn there. */
  const drawn = async () => {
    const box = await run(`(() => { const r = document.querySelector('.composer').getBoundingClientRect(); return { x: Math.round(r.x + 115), y: Math.round(r.y) }; })()`);
    const image = await win.capturePage({ x: box.x - 17, y: box.y - 52, width: 60, height: 40 }, { stayHidden: true });
    const px = image.toBitmap();
    const seen = new Set();
    for (let i = 0; i < px.length; i += 4) seen.add((px[i] >> 4 << 8) | (px[i + 1] >> 4 << 4) | (px[i + 2] >> 4));
    return seen.size;
  };
  const capture = async name => fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
  const state = () => run(`(() => {
    const s = document.querySelector('[data-transcript-scroll]'), svg = document.querySelector('[data-nekko-under-page]'), box = document.querySelector('.composer').getBoundingClientRect();
    const lift = -(new DOMMatrix(getComputedStyle(s).transform).m42);
    return { lift, shown: getComputedStyle(svg).display !== 'none', reads: integration.read.count, him: Math.round(document.querySelector('.chat-mascot-art')?.getBoundingClientRect().top - box.top), act: document.querySelector('.chat-mascot')?.dataset.chatMascotAct ?? 'none', smiles: !!document.querySelector('[data-nekko-face=smile]'), paw: getComputedStyle(document.querySelector('[data-part=page-paw]')).visibility === 'visible',
      ledge: Math.round(svg.getBoundingClientRect().top - box.top), gap: s.scrollHeight - s.scrollTop - s.clientHeight, last: Math.round([...document.querySelectorAll('[data-vt-key]')].at(-1).getBoundingClientRect().bottom) };
  })()`);
  /** A steady push down (or up) with a trackpad's small steps. */
  // On a starved computer the steps of a push come so far apart that they are separate scrolls: each push says how far.
  let widest = 0;
  const push = async (ms, delta = 24) => { widest = 0; for (let end = Date.now() + ms, sent = Date.now(); Date.now() < end;) { widest = Math.max(widest, Date.now() - sent); sent = Date.now(); win.webContents.sendInputEvent({ type: 'mouseWheel', x: Math.round(win.getContentSize()[0] / 2), y: 250, deltaX: 0, deltaY: -delta - (Date.now() % 5), hasPreciseScrollingDeltas: true, canScroll: true }); await sleep(12); } };
  const step = delta => win.webContents.sendInputEvent({ type: 'mouseWheel', x: Math.round(win.getContentSize()[0] / 2), y: 250, deltaX: 0, deltaY: -delta, hasPreciseScrollingDeltas: true, canScroll: true });
  /** The same push, for as long as it takes to have the page `px` up. */
  const pullTo = async (px, delta = 24, most = 4000) => { let s; for (const end = Date.now() + most; Date.now() < end;) { step(delta + Math.floor(Math.random() * 5)); await sleep(12); s = await state(); if (s.lift >= px) return s; } return s; };
  const until = async (test, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end;) { const s = await state(); if (test(s)) return s; await sleep(30); } return state(); };
  const fresh = async (opts = {}) => { await run(`integration.reset(${JSON.stringify(opts)})`); await sleep(1300); await run(`integration.read.count = 0`); };
  try {
    await open(900, 640);

    for (const theme of ['dark', 'light']) {
      await fresh({ theme });
      const rest = await state();
      check(`${theme}: nothing shows at rest`, !rest.shown && rest.lift === 0 && rest.act === 'none', rest);
      const empty = await drawn();
      check(`${theme}: the strip is empty at rest`, empty <= 3, empty);
      await capture(`${theme}-rest`);
      await pullTo(96);
      const pulled = await until(s => s.reads === 1);
      check(`${theme}: a long pull reads the chat once`, pulled.reads === 1, pulled);
      await sleep(430);
      const waiting = await state();
      check(`${theme}: the page waits 68 up, over the message box`, Math.abs(waiting.lift - 68) < 1 && waiting.ledge === 0, waiting);
      check(`${theme}: he is still on the message box, watching`, waiting.him === rest.him && waiting.act !== 'none' && !waiting.paw, waiting);
      const shades = await drawn();
      check(`${theme}: the spinner is drawn beside him`, shades > 6, shades);
      await capture(`${theme}-loading`);
      const pulling = await until(s => s.paw);
      check(`${theme}: he reaches back for the page`, pulling.paw && pulling.him === rest.him, pulling);
      await until(s => s.act === 'effort');
      await capture(`${theme}-closing`);
      const done = await until(s => !s.shown && s.act === 'none');
      check(`${theme}: the page is back where it was`, done.lift === 0 && done.last === rest.last && done.gap <= 1, { rest, done });
      check(`${theme}: he is pleased with himself`, done.smiles && !done.paw, done);
      check(`${theme}: one read in all`, done.reads === 1, done);
    }

    await fresh();
    await push(110);
    await sleep(700);
    let s = await state();
    check('a short push does not read', s.reads === 0 && !s.shown, s);

    await fresh();
    await run(`document.querySelector('[data-transcript-scroll]').scrollTop -= 500`);
    await sleep(300);
    s = await pullTo(100, 40);
    check('a scroll that reaches the end goes straight on into a pull', s.lift >= 100, s);
    s = await until(x => x.reads === 1, 1500);
    check('and refreshes', s.reads === 1, s);
    await until(x => !x.shown);

    await fresh();
    await run(`document.querySelector('[data-transcript-scroll]').scrollTop -= 500`);
    await sleep(300);
    for (let d = 70; d > 1; d *= 0.94) { step(Math.round(d)); await sleep(12); }
    s = await state();
    check('a flick that glides into the end does not', s.reads === 0 && s.gap <= 1 && !s.shown, s);

    await fresh();
    const { frame } = await run(`({ frame: document.querySelector('[data-transcript-scroll]').clientHeight })`);
    s = await pullTo(frame * 0.6);
    check('the page goes as high as it is pulled', s.lift >= frame * 0.6 && s.reads === 0, { ...s, frame });
    await capture('high');
    s = await until(x => x.paw && x.act === 'effort', 1500);
    check('he reaches up and hauls it back down', s.paw && s.lift > 68, s);
    await capture('haul');
    s = await until(x => !x.paw, 1500);
    check('to where it waits for the read', Math.abs(s.lift - 68) < 1 && s.reads === 1, s);
    await until(x => !x.shown);

    await fresh({ turns: 60, heavy: true });
    await run(`integration.read.delay = 20; window.steps = []; { const at = () => new DOMMatrix(getComputedStyle(document.querySelector('[data-transcript-scroll]')).transform).m42; let last = 0; const each = () => { const now = at(); steps.push(Math.abs(now - last)); last = now; if (steps) requestAnimationFrame(each); }; each(); }`);
    await pullTo(110, 14);
    for (let i = 0; i < 60; i++) { step(i % 2 ? 2 : 3); await sleep(12); } // held up there a while, so nothing is left to wait for
    await until(x => x.reads === 1);
    await until(x => !x.shown);
    const jump = await run('Math.max(...steps)');
    check('a quick read after a long pull never makes the page jump', jump < 20, jump);

    await fresh();
    await push(5000);
    s = await state();
    check('a pull that never ends is taken back from the reader, once', s.reads === 1 && !s.shown && s.lift === 0, { ...s, widest });

    await fresh();
    await run('integration.read.delay = 2500');
    await pullTo(96);
    await until(x => x.reads === 1);
    await sleep(300);
    for (let i = 0; i < 20; i++) { win.webContents.sendInputEvent({ type: 'mouseWheel', x: 450, y: 250, deltaX: 0, deltaY: 40, hasPreciseScrollingDeltas: true, canScroll: true }); await sleep(16); }
    s = await until(x => !x.shown, 1500);
    check('scrolling up takes the page back at once', !s.shown && s.gap > 100, s);

    await fresh();
    await run('integration.read.fail = true');
    await pullTo(96);
    await until(x => x.reads === 1);
    await until(x => !x.shown);
    await sleep(60);
    s = await state();
    check('a failed read closes the page without a smile', !s.smiles && s.act === 'none' && s.lift === 0, s);

    await fresh();
    await run('integration.refresh()');
    s = await until(x => x.lift > 66);
    check('Refresh this chat plays the same act', s.reads === 1 && s.shown, s);
    await until(x => !x.shown);

    await fresh({ cat: false });
    await pullTo(96);
    await until(x => x.reads === 1);
    await sleep(430);
    await capture('no-nekko');
    s = await state();
    check('without Nekko the spinner waits alone', s.lift > 66 && await drawn() > 6, s);
    s = await until(x => !x.shown);
    check('without Nekko the page shuts itself', s.lift === 0, s);

    await fresh();
    for (let i = 0; i < 5; i++) { win.webContents.sendInputEvent({ type: 'mouseWheel', x: 450, y: 250, deltaX: 0, deltaY: -120, canScroll: true }); await sleep(80); }
    s = await until(x => x.reads === 1, 1500);
    check('a mouse wheel can do it', s.reads === 1, s);
    await until(x => !x.shown);

    await fresh({ board: true });
    await pullTo(96);
    await until(x => x.reads === 1);
    await sleep(430);
    s = await state();
    check('the same on the Agents board', Math.abs(s.lift - 68) < 1 && s.ledge === 0 && await drawn() > 6, s);
    await capture('board-loading');
    await until(x => !x.shown);

    await fresh({ turns: 1 });
    await pullTo(96);
    s = await until(x => x.reads === 1);
    check('a short chat can be pulled too', s.reads === 1, { ...s, widest });
    await until(x => !x.shown);

    await open(390, 844);
    await fresh();
    await pullTo(96);
    await until(x => x.reads === 1);
    await sleep(430);
    s = await state();
    check('the same in a narrow window', s.reads === 1 && Math.abs(s.lift - 68) < 1 && s.ledge === 0 && s.act !== 'none', s);
    await capture('narrow-loading');
    await until(x => !x.shown);

    if (process.env.NEKKO_PULL_FILM) {
      await open(900, 640);
      await fresh({ theme: process.env.NEKKO_PULL_FILM });
      const film = [];
      let rolling = true;
      const t0 = Date.now();
      const roll = (async () => { while (rolling) { const t = Date.now() - t0; const image = await win.capturePage({ x: 0, y: 200, width: 900, height: 440 }, { stayHidden: true }); film.push({ t, image }); } })();
      await sleep(500);
      if (process.env.NEKKO_PULL_FROM) await run(`document.querySelector('[data-transcript-scroll]').scrollTop -= ${Number(process.env.NEKKO_PULL_FROM)}`);
      await push(Number(process.env.NEKKO_PULL_MS) || 800, 12);
      await until(x => x.reads === 1);
      await until(x => !x.shown);
      await sleep(1700);
      rolling = false;
      await roll;
      fs.mkdirSync(path.join(out, 'film'), { recursive: true });
      film.forEach(({ image }, i) => fs.writeFileSync(path.join(out, 'film', String(i).padStart(4, '0') + '.png'), image.toPNG()));
      fs.writeFileSync(path.join(out, 'film.json'), JSON.stringify(film.map(f => f.t)));
    }
  } catch (error) { report.errors.push(String(error.stack || error)); }
  report.success = report.errors.length === 0 && report.checks.every(c => c.passed);
  fs.writeFileSync(path.join(out, 'status.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  app.exit(report.success ? 0 : 1);
});
