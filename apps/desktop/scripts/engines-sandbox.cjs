// Captures the Models page's Engines block and checks what each kind of
// computer is offered. Real Electron renderer, hidden and off-screen, isolated
// from the user profile, engine and network.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const baseline = process.env.NEKKO_TEST_LABEL === 'engines-before';
app.setPath('userData', fs.mkdtempSync(path.join(out, 'profile-')));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Escapes a value for splicing into page script, as the other sandboxes do.
const UNSAFE = new RegExp('[<>/' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const js = (v) => JSON.stringify(v).replace(UNSAFE, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const ENGINES = "document.querySelector('[data-models-section=engines]')";
const row = id => `document.querySelector('[data-engine=${id}]')`;
app.whenReady().then(async () => {
  const report = { captures: [], checks: [], errors: [], window: null };
  session.defaultSession.webRequest.onBeforeRequest((req, done) => done({ cancel: !/^(file:|data:|blob:)/.test(req.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const x = Math.min(...screen.getAllDisplays().map(d => d.bounds.x));
  const y = Math.min(...screen.getAllDisplays().map(d => d.bounds.y));
  const win = new BrowserWindow({ width: 1280, height: 1100, useContentSize: true, show: false, paintWhenInitiallyHidden: true, focusable: false, skipTaskbar: true, x: x - 3000, y: y - 1600, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = source => win.webContents.executeJavaScript(source);
  const wait = async (source) => { for (let i = 0; i < 80; i++) { if (await run(source)) return; await sleep(100); } throw Error(`Timed out: ${source}`); };
  const capture = async (name, width, height, theme, section = 'local') => {
    win.setContentSize(width, height);
    await run(`fixture.theme(${js(theme)})`);
    await sleep(900);
    await run(`(() => { const w = document.querySelector('.models-workspace'); const t = document.querySelector('[data-models-section=' + ${js(section)} + ']'); w.scrollTo({ top: w.scrollTop + t.getBoundingClientRect().top - w.getBoundingClientRect().top, behavior: 'instant' }); })()`);
    await sleep(450);
    // A hidden window can hand back the frame from before the scroll: ask for one, then take the next.
    await win.capturePage(undefined, { stayHidden: true });
    await sleep(150);
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const check = async (name, source) => { await wait(source); report.checks.push(name); };
  const machine = async (name) => {
    await run(`fixture.machine(${js(name)})`);
    await wait("!!document.querySelector('[data-model-server]')");
    await run(`${ENGINES}.open = true`); await wait(`!!${row('llama')}`);
  };
  // Light: the page is mounted again in the theme, since a hidden window leaves colour transitions half way.
  const themed = async (theme) => { await run(`fixture.theme(${js(theme)}); fixture.remount()`); await wait(`!!${ENGINES} && !${ENGINES}.open`); await run(`${ENGINES}.open = true`); await wait(`!!${row('llama')}`); };
  // The shots the PR shows before and after, under the same names.
  const pair = async (name) => {
    await sleep(600);
    await capture(`${name}-open-dark`, 1280, 1100, 'dark');
    await capture(`${name}-open-narrow-dark`, 390, 1100, 'dark', 'engines');
    await themed('light');
    await capture(`${name}-open-light`, 1280, 1100, 'light');
    await capture(`${name}-open-narrow-light`, 390, 1100, 'light', 'engines');
    await themed('dark');
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await wait("!!document.querySelector('[data-model-server]')");
    // Main's engine list: the same machines, without the flyx row.
    if (baseline) { await run('fixture.legacy(true); fixture.machine("mac")'); await wait("!!document.querySelector('[data-model-server]')"); }
    await capture('mac-folded-dark', 1280, 1100, 'dark');
    await capture('mac-folded-narrow-dark', 390, 1100, 'dark');
    // Configure, where the MLX and image runtime cards used to be.
    await run("document.querySelector('[data-model-server-configure]').click()");
    await sleep(500);
    await capture('mac-configure-dark', 1280, 1100, 'dark');
    await run("document.querySelector('[data-model-server-configure]').click()");
    if (!baseline) {
      await check('Engines sits above System models and starts folded', `!${ENGINES}.open && ${ENGINES}.compareDocumentPosition(document.querySelector('[data-models-section=system]')) & Node.DOCUMENT_POSITION_FOLLOWING`);
      await check('Folded, it names the engine in use', "document.querySelector('[data-engine-in-use]').textContent === 'llama.cpp in use'");
      await check('Configure no longer lists runtimes', "!document.querySelector('[data-model-server-config]').innerText.includes('Runtimes')");
      await run("[...document.querySelectorAll('.models-navigation button')].find(b => b.textContent === 'Engines').click()");
      await check('The side menu opens Engines', `${ENGINES}.open`);
      await wait(`!!${row('squid5090')}`);
      await check('flyx says what it needs on a Mac, with no button', `${row('flyx')}.getAttribute('aria-disabled') === 'true' && ${row('flyx')}.innerText.includes('NVIDIA RTX 30 series or newer') && !${row('flyx')}.querySelector('button')`);
      await check('Every engine is listed on a Mac, usable ones first', `[...document.querySelectorAll('[data-engine-group=chat] [data-engine]')].map(e => e.dataset.engine).join() === 'llama,mlx,airllm,omlx,bloomery,basalt,flyx,squid5090'`);
      await check('Bloomery is listed on a Mac as not in this version yet, with no button', `${row('bloomery')}.getAttribute('aria-disabled') === 'true' && ${row('bloomery')}.innerText.includes('Not in this version of Nekko yet') && !${row('bloomery')}.querySelector('button')`);
      await check('llama.cpp is in use and marked Fastest; MLX is marked Most stable', `${row('llama')}.dataset.engineState === 'in-use' && ${row('llama')}.innerText.includes('Fastest') && !${row('llama')}.innerText.includes('Most stable') && ${row('mlx')}.innerText.includes('Most stable') && !${row('mlx')}.innerText.includes('Fastest')`);
      await check('An engine this Mac cannot run is disabled with the reason and no button', `${row('squid5090')}.getAttribute('aria-disabled') === 'true' && ${row('squid5090')}.innerText.includes('NVIDIA RTX 5090 only') && !${row('squid5090')}.querySelector('button') && ${row('basalt')}.innerText.includes('NVIDIA RTX 50 series only')`);
      await check('Image models have their own group', "document.querySelector('[data-engine-group=image] [data-engine=diffusion]').innerText.includes('stable-diffusion.cpp')");
      await pair('mac');
      // Choosing another installed engine.
      const find = "[...document.querySelectorAll('[data-models-section=library] button')].find(b => b.textContent.trim() === 'Find new models')";
      const format = "document.querySelector('select[aria-label=\"Catalog format\"]')";
      // The library's Find new models button is gone from the Models page; its two checks run only where it still exists.
      const hasFind = await run(`!!${find}`);
      if (hasFind) {
        await run(`${find}.click()`);
        await check('Find new models starts on GGUF while llama.cpp is in use', `${format} && ${format}.value === 'gguf'`);
      }
      await run(`[...${row('mlx')}.querySelectorAll('button')].find(b => b.textContent === 'Use').click()`);
      await check('Use puts MLX in use and saves the choice', `${row('mlx')}.dataset.engineState === 'in-use' && ${row('llama')}.dataset.engineState === 'installed' && JSON.stringify(fixture.saves()) === '[{"chatEngine":"mlx"}]'`);
      if (hasFind) await check('Find new models follows: MLX checkpoints first', `${format} && ${format}.value === 'mlx'`);
      await capture('mac-mlx-in-use-dark', 1280, 1100, 'dark');
      await machine('mac-no-mlx');
      await check('An engine not yet installed shows a download mark beside its size', `${row('mlx')}.querySelector('[data-engine-install]').getAttribute('aria-label') === 'Install MLX' && !!${row('mlx')}.querySelector('[data-engine-install] svg') && ${row('mlx')}.querySelector('[data-engine-meta]').textContent.includes('420')`);
      await capture('mac-install-dark', 1280, 1100, 'dark');
      await machine('linux5090');
      await check('Linux with an RTX 5090 offers flyx as Fastest with an Install showing its size, llama.cpp stays in use as Most stable', `${row('flyx')}.innerText.includes('Fastest') && !!${row('flyx')}.querySelector('[data-engine-install]') && ${row('llama')}.dataset.engineState === 'in-use' && ${row('llama')}.innerText.includes('Most stable') && ${row('mlx')}.innerText.includes('macOS only')`);
      await capture('linux5090-open-dark', 1280, 1100, 'dark');
      await machine('windows5090');
      await check('Windows with an RTX 5090 says squid5090 is Linux only', `${row('squid5090')}.innerText.includes('Linux only')`);
      await check('flyx is offered with its real size from the install preview, as the one primary button', `${row('flyx')}.querySelector('[data-engine-meta]').textContent === '57 MB' && ${ENGINES}.querySelectorAll('.btn-primary').length === 1 && ${row('flyx')}.querySelector('.btn-primary').matches('[data-engine-install]') && !${row('flyx')}.querySelector('[data-engine-meta]').textContent.includes('230')`);
      await check('Nothing offers Use or Uninstall for an engine that is not installed', `![...${row('flyx')}.querySelectorAll('button')].some(b => ['Use', 'Uninstall'].includes(b.textContent))`);
      await pair('windows5090');
      // Selecting a missing engine asks first: disk space and what comes with it, from the install preview.
      await run(`${row('airllm')}.querySelector('[data-engine-select]').click()`);
      await check('Selecting AirLLM opens the confirmation with its disk space and dependencies', `!!document.querySelector('[data-engine-install-dialog]') && document.querySelector('[data-engine-install-dialog]').innerText.includes('Install AirLLM?') && /About 2\\.\\d GB of disk space/.test(document.querySelector('[data-engine-install-dialog]').innerText) && document.querySelector('[data-engine-install-dialog]').innerText.includes('Python, PyTorch and airllm 4.0.1') && document.querySelector('[data-engine-install-dialog]').innerText.includes('uv-x86_64-pc-windows-msvc.zip') && document.querySelector('[data-engine-install-dialog]').innerText.includes('dependencies')`);
      await check('The dialog has the one primary button, Install, and it has focus', `document.querySelector('[data-engine-install-dialog]').querySelectorAll('.btn-primary').length === 1 && document.activeElement === document.querySelector('[data-engine-install-dialog]').querySelector('[data-install-confirm]')`);
      await capture('windows5090-airllm-confirm-dark', 1280, 1100, 'dark');
      await capture('windows5090-airllm-confirm-narrow-dark', 390, 900, 'dark', 'engines');
      await run(`[...document.querySelector('[data-engine-install-dialog]').querySelectorAll('button')].find(b => b.textContent === 'Cancel').click()`);
      await check('Cancel closes it and downloads nothing', `!document.querySelector('[data-engine-install-dialog]') && fixture.installs().length === 0`);
      await themed('light');
      await run(`${row('airllm')}.querySelector('[data-engine-install]').click()`);
      await wait(`!!document.querySelector('[data-engine-install-dialog]')`);
      await capture('windows5090-airllm-confirm-light', 1280, 1100, 'light');
      await run(`[...document.querySelector('[data-engine-install-dialog]').querySelectorAll('button')].find(b => b.textContent === 'Cancel').click()`);
      await themed('dark');
      await run(`${row('flyx')}.querySelector('[data-engine-install]').click()`);
      await check('flyx asks too: one download, about 57 MB', `!!document.querySelector('[data-engine-install-dialog]') && document.querySelector('[data-engine-install-dialog]').innerText.includes('Install flyx?') && document.querySelector('[data-engine-install-dialog]').innerText.includes('57 MB') && document.querySelector('[data-engine-install-dialog]').innerText.includes('flyx-0.2.3-windows-x86_64-cuda13.exe') && document.querySelector('[data-engine-install-dialog]').innerText.includes('One download')`);
      await capture('windows5090-flyx-confirm-dark', 1280, 1100, 'dark');
      await run(`document.querySelector('[data-engine-install-dialog]').querySelector('[data-install-confirm]').click()`);
      await check('Install starts the same install as before, for flyx only', `!document.querySelector('[data-engine-install-dialog]') && JSON.stringify(fixture.installs()) === '[[null,"flyx"]]'`);
      await machine('windows5090-flyx');
      await check('Once installed, flyx is in use with its version, and llama.cpp offers Use', `${row('flyx')}.dataset.engineState === 'in-use' && ${row('flyx')}.innerText.includes('flyx 0.2.3') && [...${row('llama')}.querySelectorAll('button')].some(b => b.textContent === 'Use')`);
      await check('An installed flyx can be uninstalled', `[...${row('flyx')}.querySelectorAll('button')].some(b => b.textContent === 'Uninstall')`);
      await capture('windows5090-flyx-open-dark', 1280, 1100, 'dark');
      // Bloomery (#4751): offered below flyx without the primary button, asks first, in use once installed.
      await machine('windows5090');
      const follows = (a, b) => `!!(${row(a)}.compareDocumentPosition(${row(b)}) & Node.DOCUMENT_POSITION_FOLLOWING)`;
      await check('Bloomery sits between flyx and llama.cpp, with its unpacked size and a quiet download mark', `${follows('flyx', 'bloomery')} && ${follows('bloomery', 'llama')} && ${row('bloomery')}.querySelector('[data-engine-meta]').textContent.includes('94') && ${row('bloomery')}.querySelector('[data-engine-install]').getAttribute('aria-label') === 'Install Bloomery' && !${row('bloomery')}.querySelector('.btn-primary')`);
      await run(`${row('bloomery')}.querySelector('[data-engine-install]').click()`);
      const dialog = "document.querySelector('[data-engine-install-dialog]')";
      await check('Bloomery asks first: one download, the build for this card, its size on disk', `!!${dialog} && ${dialog}.innerText.includes('Install Bloomery?') && ${dialog}.innerText.includes('bloomery-0.4.6-windows-x86_64-cuda-sm120a.zip') && /About 9\\d MB of disk space/.test(${dialog}.innerText) && ${dialog}.innerText.includes('One download')`);
      await capture('windows5090-bloomery-confirm-dark', 1280, 1100, 'dark');
      await capture('windows5090-bloomery-confirm-narrow-dark', 390, 900, 'dark', 'engines');
      await run(`[...${dialog}.querySelectorAll('button')].find(b => b.textContent === 'Cancel').click()`);
      await check('Cancel downloads nothing', `!${dialog} && JSON.stringify(fixture.installs()) === '[[null,"flyx"]]'`);
      await machine('windows5090-bloomery');
      await check('Once installed (flyx not), Bloomery is in use with its version; llama.cpp offers Use; it can be uninstalled', `${row('bloomery')}.dataset.engineState === 'in-use' && ${row('bloomery')}.innerText.includes('bloomery 0.4.6') && [...${row('llama')}.querySelectorAll('button')].some(b => b.textContent === 'Use') && [...${row('bloomery')}.querySelectorAll('button')].some(b => b.textContent === 'Uninstall')`);
      await pair('windows5090-bloomery');
      await machine('windows3080');
      await check('An RTX 30 series card on an old driver says why flyx is off', `${row('flyx')}.getAttribute('aria-disabled') === 'true' && ${row('flyx')}.innerText.includes('Requires NVIDIA driver 580 or newer') && !${row('flyx')}.querySelector('button')`);
      await capture('windows3080-open-dark', 1280, 1100, 'dark');
      await machine('pc');
      await check('A PC without an RTX 50 series card says so', `${row('basalt')}.innerText.includes('NVIDIA RTX 50 series only') && ${row('squid5090')}.innerText.includes('NVIDIA RTX 5090 only')`);
      await capture('pc-open-dark', 1280, 1100, 'dark');
      // Basalt (#3495): a machine where it can be installed, then used.
      await machine('windows5090');
      await check('Basalt on an RTX 5090 offers Install with the archive and the CUDA runtime in its size', `${row('basalt')}.dataset.engineState !== 'disabled' && ${row('basalt')}.querySelector('[data-engine-install]')?.getAttribute('aria-label') === 'Install Basalt' && ${row('basalt')}.querySelector('[data-engine-meta]').textContent.includes('497')`);
      await check('Basalt is not marked Fastest or Most stable, and llama.cpp stays in use', `!${row('basalt')}.innerText.includes('Fastest') && !${row('basalt')}.innerText.includes('Most stable') && ${row('llama')}.dataset.engineState === 'in-use'`);
      await run("[...document.querySelectorAll('[data-models-section=library] button')].find(b => b.textContent.includes('QUASAR')).click()");
      await wait("!!document.querySelector('[data-library-row=qwen-basalt]')");
      await sleep(400);
      await capture('basalt-after-library-pack-dark', 1280, 1100, 'dark', 'library');
      await check('A .basalt pack is listed as a Basalt pack, not as an unknown or unreadable GGUF', "(() => { const r = document.querySelector('[data-library-row=qwen-basalt]'); return !!r && r.innerText.includes('Basalt pack') && !r.innerText.includes('Unknown') && !r.innerText.includes('GGUF') && !r.querySelector('[data-model-fit=wont]'); })()");
      // The model opens on its file's settings; click only if this build still starts closed.
      await run("(() => { const t = document.querySelector('[data-library-row=qwen-basalt] [data-model-row-toggle]'); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()");
      await wait("!!document.querySelector('[data-library-row=qwen-basalt] [data-basalt-pack]')");
      await sleep(500);
      await check('Its load drawer says Basalt runs it, offers Load, and has no llama.cpp placement controls', "(() => { const d = document.querySelector('[data-library-row=qwen-basalt] [data-engine-load-drawer]'); const t = d.innerText; return t.includes('Runs on Basalt') && !!d.querySelector('[data-load]') && !t.includes('Run on') && !t.includes('More controls') && !t.includes('Context'); })()");
      await capture('basalt-after-load-drawer-dark', 1280, 1400, 'dark', 'library');
      await check('No horizontal overflow with the drawer open', 'document.documentElement.scrollWidth <= window.innerWidth');
      await capture('basalt-after-load-drawer-390-dark', 390, 1700, 'dark', 'library');
      await check('No horizontal overflow at 390px with the drawer open', 'document.documentElement.scrollWidth <= window.innerWidth');
      await machine('windows5090-basalt');
      await check('Installed Basalt offers Use and Uninstall', `[...${row('basalt')}.querySelectorAll('button')].some(b => b.textContent === 'Use') && !![...${row('basalt')}.querySelectorAll('button')].find(b => b.textContent === 'Uninstall' || b.getAttribute('aria-label')?.includes('Uninstall')) && ${row('basalt')}.querySelector('[data-engine-meta]').textContent.includes('basalt 0.6.2')`);
      await capture('basalt-after-engines-installed-dark', 1280, 1100, 'dark', 'engines');
      await run(`[...${row('basalt')}.querySelectorAll('button')].find(b => b.textContent === 'Use').click()`);
      await check('Use puts Basalt in use and saves the choice', `${row('basalt')}.dataset.engineState === 'in-use' && ${row('llama')}.dataset.engineState === 'installed' && JSON.stringify(fixture.saves().at(-1)) === '{"chatEngine":"basalt"}'`);
      await capture('basalt-after-engines-in-use-dark', 1280, 1100, 'dark', 'engines');
    
      await machine('windows5090-olddriver');
      await check('An RTX 50 series card on an old driver says why Basalt is off', `${row('basalt')}.getAttribute('aria-disabled') === 'true' && ${row('basalt')}.innerText.includes('Requires NVIDIA driver 580 or newer') && !${row('basalt')}.querySelector('button')`);
      await capture('windows5090-olddriver-open-dark', 1280, 1100, 'dark');
    }
    if (baseline) {
      // The Engines block on main, for the same machines as the pairs.
      await machine('mac');
      await pair('mac');
      await machine('windows5090');
      await pair('windows5090');
    }
    report.window = { bounds: win.getBounds(), visible: win.isVisible(), focused: win.isFocused() };
  } catch (error) {
    report.errors.push(error.stack || String(error));
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
