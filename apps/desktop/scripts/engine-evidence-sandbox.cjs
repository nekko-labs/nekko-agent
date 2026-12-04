// Electron sandbox for engine-evidence-fixture.tsx.
// Captures, for the engine check on model install (#4170):
//   engine-card.png            the real Model server card (run once per source for before/after)
//   before-download-group.png  a model install without the engine step
//   after-download-group.png   the same install with the engine update inside it (files open)
//
// Run via:
//   NEKKO_TEST_LABEL=pr-4173 NEKKO_LAYOUT_SANDBOX=engine-evidence-sandbox.cjs \
//   NEKKO_LAYOUT_FIXTURE=engine-evidence-fixture.tsx \
//   node apps/desktop/scripts/layout-evidence-integration.cjs

const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
// Values spliced into executeJavaScript, escaped as the other sandboxes do (see monitors-trio-sandbox.cjs).
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw new Error('Launch through layout-evidence-integration.cjs');

app.setPath('userData', path.join(out, 'profile'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], errors: [] };

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) =>
    done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }),
  );
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));

  const win = new BrowserWindow({
    width: 700,
    height: 400,
    useContentSize: true,
    show: false,
    focusable: false,
    skipTaskbar: true,
    x: -2200,
    y: -1500,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });

  win.on('focus', () => { report.errors.push('took focus'); });
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') report.errors.push(e.message.slice(0, 300));
  });

  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => {
    const f = path.join(out, name + '.png');
    fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
    report.captures.push(f);
    console.log('captured', f);
    return f;
  };

  /** Navigate to a hash and wait for the React component to re-render. */
  const navigate = async (hash, waitFor) => {
    await run(`location.hash = ${js(hash)}`);
    // hashchange listener in Root will update state
    await sleep(100);
    if (waitFor) {
      for (let i = 0; i < 30 && !(await run(`!!document.querySelector(${js(waitFor)})`)); i++) {
        await sleep(100);
      }
    }
    await sleep(400);
  };

  try {
    const indexHtml = path.join(out, 'index.html');
    await win.loadFile(indexHtml);

    // Wait for the React root to render
    for (let i = 0; i < 30 && !(await run("!!document.querySelector('[data-evidence-root]')")); i++) {
      await sleep(100);
    }
    await sleep(500);

    // 1. The real Model server card. Built from this branch it carries the
    // newest-release offer; built from main (NEKKO_TEST_SOURCE) it is the before.
    await navigate('#engine-card', '[data-engine-section], [data-newest-release], button');
    await sleep(800);
    report.newestReleaseOffer = await run("!!document.querySelector('[data-newest-release]')");
    await shot('engine-card');

    // 3. Before: model download group without engine step
    await navigate('#download-group-before', '[data-download-rows]');
    await shot('before-download-group');

    // 4. After: model download group with engine update step: open the file list
    await navigate('#download-group-after', '[data-download-rows]');
    // Open the "N files" <details> so the engine step row is visible
    await run("Array.from(document.querySelectorAll('details')).forEach(d => d.open = true)");
    await sleep(300);
    // Resize window to fit expanded content
    const bodyHeight = await run('document.body.scrollHeight');
    win.setContentSize(700, Math.min(Math.max(bodyHeight + 20, 200), 600));
    await sleep(200);
    await shot('after-download-group');

  } catch (e) {
    report.errors.push(String((e && e.stack) || e));
  }

  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.captures.length >= 3 && report.errors.length === 0 ? 0 : 1);
});
