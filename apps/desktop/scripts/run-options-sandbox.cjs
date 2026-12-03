// Captures the real ModelDetail (with its Ways to run section) and the real
// first-local-model preference step in a hidden, off-screen, non-focusable
// window, in Light and Dusk at 1280 and 390 px, and asserts what they show
// against the nekko-bench feed. NEKKO_TEST_LABEL=before skips the assertions
// (main has no such section). See run-options-fixture.tsx.
const { app, BrowserWindow, screen, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const label = process.env.NEKKO_TEST_LABEL || 'after';
const before = label === 'before';
const feedPath = process.env.NEKKO_BENCH_FEED || path.join(os.homedir(), 'code', 'nekko-bench', 'results', 'index.json');
const feed = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
const profile = fs.mkdtempSync(path.join(out, 'profile-'));
app.setPath('userData', profile);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What the feed says, computed here independently of the components.
const website = (combo) => feed.results.find((r) => r.combo === combo && r.workload === 'website');
const DSPINE = 'qwen3.8-27b/flyx/dspine';
const MTP = 'qwen3.8-27b/llama/mtp';
const line = (r) => `about ${Math.round(r.wallS / r.prompts)} s a website, ${Math.round(r.decodeTps)} tok/s, ${Math.round(r.avgWatts)} W`;

app.whenReady().then(async () => {
  const report = { label, errors: [], checks: [], captures: [] };
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file:|data:|blob:)/.test(request.url) }));
  session.defaultSession.setPermissionRequestHandler((_web, _perm, done) => done(false));
  const displays = screen.getAllDisplays().map((d) => d.bounds);
  const x = Math.min(...displays.map((d) => d.x)), y = Math.min(...displays.map((d) => d.y));
  const win = new BrowserWindow({ x: x - 12000, y: y - 12000, width: 1280, height: 1000, useContentSize: true, show: false, focusable: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (js) => win.webContents.executeJavaScript(js);
  const wait = async (js) => {
    for (let i = 0; i < 100; i++) { if (await run(js)) return; await delay(50); }
    throw new Error(`Timed out: ${js}`);
  };
  const check = async (name, js) => { await wait(js); report.checks.push(name); };
  const verify = (name, ok, detail) => { assert(ok, `${name}${detail ? `: ${detail}` : ''}`); report.checks.push(name); };
  const show = async (mode, theme, width) => {
    await run(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); fixture.mode = ${JSON.stringify(mode)}; fixture.render()`);
    win.setContentSize(width, 1000);
    await wait(mode.startsWith('model')
      ? `!!document.querySelector('[data-run-options]') || ${before} && !!document.querySelector('h1')`
      : `!!document.querySelector('[data-first-local-model="ready"]')`);
    await delay(300);
    const height = Math.min(2600, Math.max(1000, await run('document.documentElement.scrollHeight')));
    win.setContentSize(width, height);
    await delay(300);
  };
  const capture = async (name) => {
    win.webContents.invalidate();
    const image = await win.capturePage(undefined, { stayHidden: true });
    assert(!image.isEmpty(), `empty capture ${name}`);
    const file = path.join(out, `${label}-${name}.png`);
    fs.writeFileSync(file, image.toPNG());
    report.captures.push(file);
  };
  const rowText = (combo) => `document.querySelector('[data-run-option=${JSON.stringify(combo)}]')?.innerText ?? ''`;

  try {
    const bounds = win.getBounds();
    report.background = { bounds, visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable() };
    assert(!win.isVisible() && !win.isFocused() && !win.isFocusable() && bounds.x + bounds.width < x && bounds.y + bounds.height < y, 'window must be hidden, off-screen and non-focusable');
    await win.loadFile(path.join(out, 'index.html'));
    await run('1');
    await run(`fixture.setFeed(${JSON.stringify(feed)})`);

    for (const theme of ['light', 'dark']) {
      const t = theme === 'dark' ? 'dusk' : 'light';
      for (const width of [1280, 390]) {
        await show('model-5090', theme, width);
        await capture(`model-${t}-${width}`);
        if (!before) {
          const at = `${t} ${width}`;
          await wait(`!!document.querySelector('[data-run-option-numbers]') && !!document.querySelector('[data-run-option-note]')`);
          // The website tok/s for flyx + DSpine is the feed's, rounded as shown.
          const want = `${Math.round(website(DSPINE).decodeTps)} tok/s`;
          verify(`${at}: flyx + DSpine shows ${want}`, (await run(rowText(DSPINE))).includes(want), await run(rowText(DSPINE)));
          verify(`${at}: Nekko default shows ${Math.round(website(MTP).decodeTps)} tok/s`, (await run(rowText(MTP))).includes(`${Math.round(website(MTP).decodeTps)} tok/s`));
          verify(`${at}: seven ways to run listed`, (await run(`document.querySelectorAll('[data-run-option]').length`)) === 7);
          // Exactly one filled primary button in the Ways to run section, and it is the Recommended row's.
          verify(`${at}: exactly one filled primary button on the whole model page`, (await run(`document.querySelectorAll('button.btn-primary').length`)) === 1, String(await run(`document.querySelectorAll('button.btn-primary').length`)));
          verify(`${at}: exactly one filled primary button in Ways to run`, (await run(`document.querySelectorAll('[data-run-options] .btn-primary').length`)) === 1);
          verify(`${at}: the primary button is on the Recommended row`, await run(`!!document.querySelector('[data-run-option=${JSON.stringify(DSPINE)}] .btn-primary')`));
          // Tags only where the picks say: Recommended and Fastest on DSpine, Most reliable on llama + MTP, none elsewhere.
          const tags = await run(`Object.fromEntries([...document.querySelectorAll('[data-run-option]')].map(r => [r.dataset.runOption, ['Recommended','Fastest','Most reliable'].filter(t => r.innerText.includes(t))]))`);
          const expected = Object.fromEntries(feed.combos ? Object.keys(feed.combos).map((c) => [c, c === DSPINE ? ['Recommended', 'Fastest'] : c === MTP ? ['Most reliable'] : []]) : []);
          assert.deepEqual(tags, expected, 'tags');
          report.checks.push(`${at}: tags only where the picks say`);
          const sectionTags = await run(`(document.querySelector('[data-run-options]').innerText.match(/Recommended|Fastest|Most reliable/g) ?? []).length`);
          verify(`${at}: the three tags appear nowhere else in the section`, sectionTags === 3, String(sectionTags));
          const basalt = await run(rowText('qwen3.8-27b/basalt/pack'));
          verify(`${at}: Basalt reads "Not in this version of Nekko yet" with no button`, basalt.includes('Not in this version of Nekko yet') && !(await run(`!!document.querySelector('[data-run-option="qwen3.8-27b/basalt/pack"] button')`)));
          verify(`${at}: no "Coming soon"`, !(await run('document.body.innerText')).includes('Coming soon'));
          verify(`${at}: flyx size comes from the install preview (60 MB)`, (await run(rowText(DSPINE))).includes('Installs flyx first (60 MB)') && !(await run('document.body.innerText')).includes('230'));
          verify(`${at}: measured label names the GPU`, (await run(`document.querySelector('[data-run-options-measured]')?.innerText`)) === 'Measured on NVIDIA GeForce RTX 5090');
          verify(`${at}: risks sit behind one disclosure, closed`, (await run(`document.querySelectorAll('[data-run-options] details').length === 1 && !document.querySelector('[data-run-options] details').open`)));
          verify(`${at}: no em dash in Ways to run`, !(await run(`document.querySelector('[data-run-options]').textContent`)).includes('\u2014'));
          verify(`${at}: no horizontal overflow`, await run('document.documentElement.scrollWidth <= innerWidth'), await run('document.documentElement.scrollWidth + ">" + innerWidth'));
        }
        await show('preference-5090', theme, width);
        await capture(`preference-${t}-${width}`);
        if (!before) {
          const at = `${t} ${width}`;
          await wait(`!!document.querySelector('[data-preference-example]')`);
          verify(`${at}: preference is three radio rows`, (await run(`document.querySelectorAll('[data-first-local-model] [role=radio]').length`)) === 3);
          verify(`${at}: preference has exactly one filled primary button`, (await run(`document.querySelectorAll('[data-first-local-model] .btn-primary').length`)) === 1);
          const ex = await run(`Object.fromEntries([...document.querySelectorAll('[data-preference]')].map(r => [r.dataset.preference, r.querySelector('[data-preference-example]')?.innerText]))`);
          assert.deepEqual(ex, { recommended: line(website(DSPINE)), fastest: line(website(DSPINE)), reliable: line(website(MTP)) }, 'preference examples');
          report.checks.push(`${at}: each choice shows one comparable example from the feed (${ex.recommended} / ${ex.reliable})`);
          verify(`${at}: no cards or borders in the question`, !(await run(`!!document.querySelector('[data-first-local-model] .provider-step .card')`)));
          verify(`${at}: no horizontal overflow`, await run('document.documentElement.scrollWidth <= innerWidth'));
        }
      }
    }

    // Another GPU: the numbers are the measured card's and the label says so.
    await show('model-4080', 'light', 1280);
    await capture('model-4080-light-1280');
    if (!before) {
      verify('4080: label says the numbers are another GPU', (await run(`document.querySelector('[data-run-options-measured]')?.innerText`)) === 'Measured on NVIDIA GeForce RTX 5090, not your GPU');
      verify('4080: picks still tag Recommended on flyx + DSpine and Most reliable on llama + MTP', (await run(rowText(DSPINE))).includes('Recommended') && (await run(rowText(MTP))).includes('Most reliable'));
      verify('4080: exactly one filled primary button on the whole model page', (await run(`document.querySelectorAll('button.btn-primary').length`)) === 1);
      verify('4080: exactly one filled primary button in Ways to run', (await run(`document.querySelectorAll('[data-run-options] .btn-primary').length`)) === 1);
    }
  } catch (error) { report.errors.push(error.stack || String(error)); }
  if (!before && report.errors.length === 0) report.checks.push('no renderer errors');
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* the profile is in the ignored .shots dir */ }
  app.exit(report.errors.length ? 1 : 0);
});
