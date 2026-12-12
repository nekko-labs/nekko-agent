// Launch with layout-evidence-integration.cjs and NEKKO_LAYOUT_FIXTURE=markdown-tables-fixture.tsx.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const gif = require('./evidence-gif.cjs');
const out = process.env.NEKKO_INTEGRATION_OUT;
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(url) }));
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  const win = new BrowserWindow({ title: 'Markdown table evidence (isolated)', width: 900, height: 560, useContentSize: true, show: false, focusable: false, webPreferences: { offscreen: true, sandbox: true, backgroundThrottling: false } });
  const metrics = [];
  const run = (code) => win.webContents.executeJavaScript(code);
  const updated = !process.env.NEKKO_TEST_SOURCE;
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await run(`document.fonts.ready.then(() => true)`);
    for (const [size, width] of [['wide', 900], ['narrow', 390]]) {
      win.setContentSize(width, 560);
      await sleep(250);
      const measured = await run(`(() => {
        const table = document.querySelector('table'), scroller = table.parentElement;
        const first = table.querySelector('th');
        const range = document.createRange(); range.selectNodeContents(first);
        const lines = new Set([...range.getClientRects()].map(r => r.top)).size;
        return { width: innerWidth, lines, scroll: scroller.scrollWidth - scroller.clientWidth,
          page: document.documentElement.scrollWidth, cards: table.querySelectorAll('.md-link-card').length,
          links: table.querySelectorAll('a').length, proseCard: !!document.querySelector('p .md-link-card') };
      })()`);
      metrics.push(measured);
      if (updated) {
        assert(measured.lines <= 3 && measured.page === width && measured.cards === 0 && measured.links === 4 && measured.proseCard);
        assert(size === 'wide' ? measured.scroll === 0 : measured.scroll > 0);
      }
      const frame = async () => (await win.capturePage(undefined, { stayHidden: true })).toPNG();
      fs.writeFileSync(path.join(out, `table-${size}-${updated ? 'after' : 'before'}.png`), await frame());
      if (updated && size === 'narrow') {
        const frames = [await frame()];
        for (let i = 1; i <= 14; i++) {
          win.webContents.sendInputEvent({ type: 'mouseWheel', x: 180, y: 110, deltaX: -Math.ceil(measured.scroll / 14), deltaY: 0 });
          await sleep(75);
          frames.push(await frame());
        }
        const visible = await run(`(() => {
          const last = document.querySelector('th:last-child a'), scroller = last.closest('table').parentElement;
          return last.getBoundingClientRect().right <= scroller.getBoundingClientRect().right + 1 && scroller.scrollLeft > 0 && window.scrollX === 0;
        })()`);
        assert(visible, 'Horizontal wheel reaches the last link without scrolling the page');
        gif(path.join(out, 'table-narrow-scroll.gif'), frames, [60, ...Array(13).fill(8), 80]);
      }
    }
    assert(!win.isVisible() && !win.isFocused());
    console.log(JSON.stringify(metrics));
  } catch (err) { console.error(err, metrics); process.exitCode = 1; }
  finally { win.destroy(); app.exit(process.exitCode ?? 0); }
});
