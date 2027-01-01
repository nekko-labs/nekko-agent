// Hidden full-app evidence; isolated profile, stubbed files, no network or OS input.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'verification-profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { captures: [], metrics: {}, errors: [] };
// For a matched comparison, require the image tap to do nothing on base and
// to open the same image on head. The usual placement captures still run.
const viewerMode = process.env.NEKKO_VERIFY_PHOTO_VIEWER;
const assert = require('node:assert/strict');
const raster = viewerMode?.startsWith('raster-');
const thumbnailOnly = viewerMode === 'raster-after';
const extension = raster ? 'png' : 'svg';
function rasterUrl(side, width) {
  const { PNG } = require('pngjs');
  const h = width * 2 / 5;
  const png = new PNG({ width, height: h });
  for (let y = 0; y < h; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const stripe = (x > width / 8 && x < 7 * width / 8 && y > h / 4 && y < h / 2) ? 60 : 0;
    const rgb = side === 'Before' ? [45, 65, 95] : [30, 110, 95];
    for (let c = 0; c < 3; c++) png.data[i + c] = rgb[c] + stripe;
    png.data[i + 3] = 255;
  }
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
}

// Synthetic illustration content: fixture only, never claimed as real UI evidence.
const svg = side => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="240"><rect width="600" height="240" fill="${side === 'Before' ? '#334155' : '#0f766e'}"/><text x="30" y="130" font-size="30" fill="white">${side}: fixture screenshot</text></svg>`;
const reply = `Updated the example surface. These are fixture illustrations for testing the comparison UI.\n\n![Before: Example surface](C:/demo/before.${extension})\n![After: Example surface](C:/demo/after.${extension})\n\n**Verified**\nCaptured fixture images only; not approved.\n\n**Next step**\nCompare both screenshots and review the visual change.`;
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:|about:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const displays = screen.getAllDisplays();
  const win = new BrowserWindow({ width: 1440, height: 1000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: Math.min(...displays.map(d => d.bounds.x)) - 1700, y: -1500, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = code => win.webContents.executeJavaScript(code, true);
  const waitFor = async (code, message) => {
    for (let i = 0; i < 60; i++) { if (await run(code)) return; await sleep(40); }
    assert.fail(message);
  };
  win.on('focus', () => report.errors.push('Window received focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run('!!window.layoutFixture && !!document.querySelector("[data-command-wall]")'); i++) await sleep(100);
    await run(`(() => {
      const f = window.layoutFixture;
      window.evidenceOpened = [];
      f.store.setState({ openFilePane: (p, s) => window.evidenceOpened.push({ path:p, session:s }) });
      window.evidenceReads = { originals: [], previews: [] };
      f.bridge.readFile = async p => {
        if (!${!!raster}) return { content: p.endsWith('before.svg') ? ${JSON.stringify(svg('Before'))} : ${JSON.stringify(svg('After'))}, binary: false, truncated: false };
        window.evidenceReads.originals.push(p);
        if (${thumbnailOnly}) await new Promise(resolve => setTimeout(resolve, 350));
        return { content:'', binary: true, truncated: false, imageDataUrl: p.endsWith('before.png') ? ${JSON.stringify(raster ? rasterUrl('Before', 1920) : '')} : ${JSON.stringify(raster ? rasterUrl('After', 1920) : '')} };
      };
      f.bridge.readImageThumbnails = async items => Promise.all(items.map(item => f.bridge.readImageThumbnail(item.path)));
      f.bridge.readImageThumbnail = async p => {
        window.evidenceReads.previews.push(p);
        return { content:'', binary: true, truncated: false, imageDataUrl: p.endsWith('before.png') ? ${JSON.stringify(raster ? rasterUrl('Before',  760) : '')} : ${JSON.stringify(raster ? rasterUrl('After', 760) : '')} };
      };
      const s = f.records[0];
      s.messages = [{ id:'u1', role:'user', content:'Update this surface.', createdAt:Date.now()-60000 }, { id:'a1', role:'assistant', content:${JSON.stringify(reply)}, createdAt:Date.now()-30000 }];
      f.putCachedSession(s); f.store.getState().openChatPane(s.id);
      const st = f.store.getState(); f.store.setState({ settings:{...st.settings,commandWall:{...(st.settings.commandWall||{}),dock:{show:false}}} });
    })()`);
    await sleep(500);
    await run(`(() => { const hit = [...document.querySelectorAll('button,[role="button"],a,[tabindex]')].find(e => e.textContent.includes('Persist quota history') || e.textContent.includes('Persist qu')); hit?.click(); })()`);
    await sleep(2500);
    await win.webContents.insertCSS('*,*::before,*::after{animation:none!important;transition:none!important}');
    if (viewerMode) {
      assert.doesNotMatch(await run('document.body.innerText'), /Cannot use 'in' operator to search for 'error' in null/, 'Invalid fixture bridge response');
      if (thumbnailOnly) {
        const reads = await run('window.evidenceReads');
        assert.equal(reads.originals.length, 0, 'loading the chat must not read any original');
        assert.deepEqual([...new Set(reads.previews)].sort(), ['C:/demo/after.png', 'C:/demo/before.png']);
      }
      for (const width of [1440, 480]) {
        win.setContentSize(width, 900);
        for (const side of ['Before', 'After']) {
          const placement = side === 'Before' ? 'inline' : 'next-step';
          const selector = JSON.stringify(`[data-verification-evidence="${placement}"] img[alt^="${side}:"]`);
          assert(await run(`!!document.querySelector(${selector})`), `${width}: missing ${placement} ${side} image`);
          const metrics = await run(`(() => {
            const img = document.querySelector(${selector});
            img.scrollIntoView({block:'center', behavior:'instant'});
            const button = img.closest('button');
            button?.focus({preventScroll:true});
            return {src:img.getAttribute('src'), width: img.naturalWidth, alt:img.alt, button:button?.getAttribute('aria-label') ?? null};
          })()`);
          await sleep(150);
          const point = await run(`(() => {
            const r = document.querySelector(${selector}).getBoundingClientRect();
            const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
            return {x, y, hit:document.elementFromPoint(x,y) === document.querySelector(${selector})};
          })()`);
          assert(point.hit, `${width}: the ${side} image must be hit-testable`);
          const originals = await run('window.evidenceReads.originals.length');
          if (raster && side === 'Before') {
            const file = path.join(out, `chat-${width}.png`);
            fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden:true })).toPNG());
            report.captures.push(file);
          }
          win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
          win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
          let loadingFrame;
          if (thumbnailOnly && width === 1440 && side === 'Before') {
            await waitFor(`document.querySelector(${selector}).closest('button')?.getAttribute('aria-busy') === 'true'`, 'The thumbnail must indicate the original is loading');
            loadingFrame = (await win.capturePage(undefined, { stayHidden:true })).toPNG();
          }
          if (raster) await waitFor(`document.querySelector('[data-photo-viewer] img')?.naturalWidth === 1920`, 'Original must finish decoding');
          else await sleep(250);
          const shown = await run(`(() => {
            const viewer = document.querySelector('[data-photo-viewer]');
            const img = viewer?.querySelector('img');
            return viewer ? {src:img?.getAttribute('src'), alt:img?.alt, width:img?.naturalWidth, modal:viewer.closest('[role="dialog"]')?.getAttribute('aria-modal')} : null;
          })()`);
          if (raster) {
            assert.equal(metrics.width, thumbnailOnly ? 760 : 1920);
            assert.equal(shown?.width, 1920, 'viewer must show the full-resolution original');
            assert.equal(shown.modal, 'true');
            assert.equal(shown.alt, metrics.alt);
            assert.equal(shown.src === metrics.src, !thumbnailOnly);
            assert.equal(await run('window.evidenceReads.originals.length'), originals + Number(thumbnailOnly));
            if (thumbnailOnly) assert.equal(await run('window.evidenceReads.originals.at(-1)'), `C:/demo/${side.toLowerCase()}.png`);
          } else if (viewerMode === 'head') {
            assert.equal(metrics.button, `Open ${metrics.alt} in photo viewer`);
            assert.deepEqual(shown, { src: metrics.src, alt: metrics.alt, width: metrics.width, modal: 'true' });
          } else {
            assert.equal(metrics.button, null);
            assert.equal(shown, null);
          }
          const file = path.join(out, `viewer-${viewerMode}-${width}-${side.toLowerCase()}.png`);
          fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden:true })).toPNG());
          report.captures.push(file);
          if (loadingFrame) {
            const gif = path.join(out, 'open-original.gif');
            require('./evidence-gif.cjs')(gif, [fs.readFileSync(path.join(out, `chat-${width}.png`)), loadingFrame, fs.readFileSync(file)], [80, 35, 120]);
            report.captures.push(gif);
          }
          if (shown) {
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
            win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
            await sleep(150);
            assert(await run(`!document.querySelector('[data-photo-viewer]') && document.activeElement === document.querySelector(${selector}).closest('button')`), 'Escape must close and return focus');
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
            win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
            await waitFor(`document.querySelector('[data-photo-viewer] img')?.alt === ${JSON.stringify(metrics.alt)}`, 'Space must open the same image');
            await run(`document.querySelector('[data-photo-viewer] [aria-label="Close image"]').click()`);
            await sleep(150);
            assert(await run(`!document.querySelector('[data-photo-viewer]')`), 'Close must dismiss the viewer');
          }
        }
      }
    } else for (const theme of ['dark','light']) for (const width of [1440,720]) {
      win.setContentSize(width,1000);
      await run(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      await sleep(600);
      for (const place of ['inline','next-step']) {
        await run(`(document.querySelector('[data-verification-evidence="${place}"]') || document.querySelector('[data-chat-surface]'))?.scrollIntoView({block:'center'})`);
        await sleep(400);
        const file = path.join(out, `${theme}-${width}-${place}.png`);
        fs.writeFileSync(file, (await win.capturePage(undefined,{stayHidden:true})).toPNG()); report.captures.push(file);
      }
    }
    report.metrics = await run(`(() => { const panels=[...document.querySelectorAll('[data-verification-evidence]')]; const images=panels.map(p=>({place:p.dataset.verificationEvidence, images:p.querySelectorAll('img').length})); const button=[...document.querySelectorAll('[data-verification-evidence="next-step"] button')].find(b=>b.textContent.includes('Open source')); button?.click(); return {images,opened:window.evidenceOpened}; })()`);
    if (viewerMode) {
      assert.deepEqual(report.metrics.images, [{ place: 'inline', images: 2 }, { place: 'next-step', images: 2 }]);
      assert.deepEqual(report.metrics.opened, [{ path:`C:/demo/before.${extension}`, session:'a' }]);
    }
    if (win.isVisible() || win.isFocused()) report.errors.push('Window visible or focused');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  finally { fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)); win.destroy(); app.exit(report.errors.length ? 1 : 0); }
});
