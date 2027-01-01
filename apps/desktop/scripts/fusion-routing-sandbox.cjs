// Hidden, non-focusable native Electron windows. Separate profile, no external
// network, no credentials, and a synthetic bridge. Captures real components.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-fusion-evidence-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {}); // Keep the harness alive between disposable windows.
const results = [], windows = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(win, expression) {
  for (let n = 0; n < 80; n++) { if (await win.webContents.executeJavaScript(`!!(${expression})`)) return; await sleep(50); }
  throw Error(`Timeout: ${expression}`);
}
async function check(win, label, expression) {
  const passed = await win.webContents.executeJavaScript(`!!(${expression})`);
  results.push({ label, passed }); if (!passed) {
    results.push({ diagnostic: await win.webContents.executeJavaScript('({state: window.integration.state(), text: document.body.innerText})') });
    throw Error(label);
  }
}
async function capture(win, name) {
  // A hidden window repaints only when asked, and a capture returns the frame before it:
  // take one to paint, let transitions settle, then take the real one.
  await sleep(120);
  win.webContents.invalidate();
  await win.capturePage(undefined, { stayHidden: true, stayAwake: false });
  await sleep(300);
  win.webContents.invalidate();
  await sleep(60);
  const png = await win.capturePage(undefined, { stayHidden: true, stayAwake: false }); fs.writeFileSync(path.join(out, name + '.png'), png.toPNG());
}
async function open(query, theme, width, height = 900) {
  const win = new BrowserWindow({ title: 'Nekko Fusion column · isolated', width, height,
    show: false, focusable: false, paintWhenInitiallyHidden: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  windows.push(win);
  win.webContents.on('console-message', (_e, _l, message) => { if (message.includes('Error')) results.push({ console: message }); });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await win.loadFile(path.join(out, 'index.html'), { query });
  await wait(win, 'window.integration');
  await win.webContents.executeJavaScript(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
  // A hidden window advances a transition only when it paints, so stills would catch one halfway.
  await win.webContents.insertCSS('*, *::before, *::after { transition: none !important; }');
  await wait(win, "document.querySelector('[data-fusion-column]')");
  await sleep(180); return win;
}
const radio = (group, label) => `[...document.querySelectorAll('[aria-label="${group}"] [role="radio"]')].find((b) => b.textContent.trim().startsWith('${label}'))`;
const top = (selector) => `document.querySelector('${selector}').getBoundingClientRect().top`;

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_w, _p, callback) => callback(false));
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_d, cb) => cb({ cancel: true }));
  for (const theme of ['light', 'dark']) for (const width of [1200, 390]) {
    const win = await open({ mode: 'off' }, theme, width);
    const run = (s) => win.webContents.executeJavaScript(s);
    await check(win, `${width}: Fusion is a third column, first in the stack when narrow`, width === 1200
      ? `document.querySelector('[data-model-layout="three"]') && ${top('[data-fusion-column]')} <= ${top('[data-model-column="cloud"]')} + 1 && document.querySelector('[data-fusion-column]').getBoundingClientRect().left > document.querySelector('[data-model-column="local"]').getBoundingClientRect().left`
      : `document.querySelector('[data-model-layout="stack"]') && ${top('[data-fusion-column]')} < ${top('[data-model-column="cloud"]')}`);
    await check(win, 'Automatic heading, and no source filter until a search', "document.body.innerText.includes('Automatic') && !document.querySelector('[aria-label=\"Model source\"]')");
    await check(win, 'Off: Fusion is recommended with the switch off', "document.querySelector('[data-fusion-recommended]') && document.querySelector('[data-fusion-column] [aria-checked=false][role=switch]')");
    await capture(win, `column-off-${theme}-${width}`);

    await run(`document.querySelector('[data-fusion-column] [aria-checked=false][role=switch]').click()`);
    await wait(win, "window.integration.state().mode === 'all'");
    await check(win, 'Use Fusion routes the chat', "window.integration.state().model === '__auto__' && document.querySelector('[aria-label=\"Automatic for this chat\"]')");
    await check(win, 'Lead and Subagents each offer Cloud or Local', "document.querySelector('[aria-label=\"Lead prefers\"]') && document.querySelector('[aria-label=\"Subagents prefer\"]')");
    await run(`${radio('Lead prefers', 'Local')}.click()`);
    await wait(win, "window.integration.state().settings.fusion?.lead === 'local'");
    await run(`${radio('Subagents prefer', 'Local')}.click()`);
    await wait(win, "window.integration.state().settings.orchestration.subagentModel === 'auto-local'");
    await check(win, 'A strong local model leads; a weak one only takes subagent jobs', "document.querySelector('[data-fusion-lead]').innerText.includes('Qwen 32B leads everyday tasks') && document.querySelector('[data-fusion-subagents]').innerText.includes('2 local models are strong enough')");
    await check(win, 'Approach is a four-way choice', `document.querySelectorAll('[aria-label="Automatic approach"] [role="radio"]').length === 4`);
    await run(`${radio('Automatic approach', 'Quality first')}.click()`);
    await wait(win, "window.integration.state().settings.fusion?.strategy === 'quality'");
    await capture(win, `column-on-${theme}-${width}`);

    await run(`document.querySelector('[data-fusion-models-row]').click()`);
    await wait(win, "document.querySelector('[data-fusion-models]')");
    await check(win, 'Header boxes sit right of their labels, lined up with the row boxes', `(() => {
      const heads = ['lead', 'subagents'].map((r) => document.querySelector('[data-fusion-column-head="' + r + '"] input').getBoundingClientRect());
      const row = [...document.querySelectorAll('[data-fusion-model="cloud::gpt-5"] input')].map((i) => i.getBoundingClientRect());
      return heads.every((h, i) => Math.abs(h.left - row[i].left) < 1.5);
    })()`);
    await check(win, 'A model too small to lead cannot be ticked for Lead', "document.querySelector('[aria-label=\"Qwen 8B: lead\"]').disabled && !document.querySelector('[aria-label=\"Qwen 8B: subagents\"]').disabled");
    await check(win, 'An unclassified model asks for a tier', "document.querySelector('[data-fusion-model=\"local::custom-coder\"]').innerText.includes('No tier yet')");
    await run(`document.querySelector('[aria-label="gpt-5-mini: lead"]').click()`);
    await wait(win, "window.integration.state().settings.fusion?.excluded?.lead?.includes('cloud::gpt-5-mini')");
    await check(win, 'The Lead header box shows some ticked', "document.querySelector('[data-fusion-column-head=\"lead\"] input').indeterminate");
    await capture(win, `models-${theme}-${width}`);
    await run(`document.querySelector('[data-fusion-models-back]').click()`);
    await wait(win, "document.querySelector('[data-fusion-column]')");

    await run(`(() => { const input = document.querySelector('[aria-label="Filter models"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'qwen'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await wait(win, "document.querySelector('[aria-label=\"Model source\"]')");
    await check(win, 'Searching shows the source filter inside the search field and sets Fusion aside', `(() => {
      const field = document.querySelector('[aria-label="Filter models"]').getBoundingClientRect();
      const filter = document.querySelector('[aria-label="Model source"]').getBoundingClientRect();
      return filter.left >= field.left && filter.right <= field.right + 1 && filter.top >= field.top - 1 && filter.bottom <= field.bottom + 1 && !document.querySelector('[data-fusion-column]');
    })()`);
    await capture(win, `search-${theme}-${width}`);
    await run(`(() => { const input = document.querySelector('[aria-label="Filter models"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await wait(win, "document.querySelector('[data-fusion-column]') && !document.querySelector('[aria-label=\"Model source\"]')");

    await run(`document.querySelector('[aria-label="Automatic for this chat"]').click()`);
    await wait(win, "window.integration.state().mode === 'off'");
    await check(win, 'Fusion off lands on a concrete model', "window.integration.state().model === 'gpt-5' && document.querySelector('[data-fusion-column] [aria-checked=false][role=switch]')");
    win.destroy();
  }

  // The states that depend on what this computer can run, and an Auto chat from before.
  for (const [name, query] of [['weak', { mode: 'all', local: 'weak' }], ['none', { mode: 'all', local: 'none' }], ['provider', { mode: 'provider' }]]) {
    for (const width of [1200, 390]) {
      const win = await open(query, 'light', width);
      const run = (s) => win.webContents.executeJavaScript(s);
      if (name === 'weak') {
        await run(`${radio('Lead prefers', 'Local')}.click()`);
        await run(`${radio('Subagents prefer', 'Local')}.click()`);
        await wait(win, "window.integration.state().settings.fusion?.lead === 'local'");
        await check(win, 'A local model too small to lead says so, and cloud leads', "document.querySelector('[data-fusion-lead] [data-fusion-status=\"warn\"]').innerText.includes('Qwen 8B is too small to drive a chat') && document.querySelector('[data-fusion-subagents]').innerText.includes('Qwen 8B takes subagent jobs')");
      }
      if (name === 'none') await check(win, 'With no local model, Fusion says it uses the cloud', "document.querySelector('[data-fusion-no-local]') && !document.querySelector('[aria-label=\"Lead prefers\"]')");
      if (name === 'provider') {
        await check(win, 'An Auto chat from before uses Automatic on its provider', "document.body.innerText.includes('Stays on ChatGPT.') && document.querySelector('[data-fusion-allow-all]') && document.body.innerText.includes('Automatic')");
        await capture(win, `column-old-auto-light-${width}`);
        await run(`document.querySelector('[aria-label="Automatic"] button[data-fusion-allow-all]').click()`);
        await wait(win, "window.integration.state().mode === 'all'");
      } else await capture(win, `column-${name}-light-${width}`);
      win.destroy();
    }
  }

  // A catalog longer than the picker: one scroller, with the last model and the footer reachable in it.
  for (const [width, height] of [[1200, 900], [1200, 480], [1200, 380], [800, 480], [390, 700]]) {
    const win = await open({ mode: 'all', many: '1' }, 'dark', width, height);
    const run = (s) => win.webContents.executeJavaScript(s);
    await run(`document.querySelector('[data-fusion-models-row]').click()`);
    await wait(win, "document.querySelector('[data-fusion-models-foot]')");
    await run(`(() => { const list = document.querySelector('[data-fusion-models-foot]').previousElementSibling; list.scrollTop = list.scrollHeight; })()`);
    await capture(win, `models-long-dark-${width}x${height}`);
    if (width >= 600) await check(win, `${width}x${height}: the last model and the footer are in view with one scroller`, `(() => {
      const column = document.querySelector('[data-model-fusion]');
      const foot = document.querySelector('[data-fusion-models-foot]');
      const last = [...document.querySelectorAll('[data-fusion-model]')].at(-1).getBoundingClientRect();
      return column.scrollHeight <= column.clientHeight + 1
        && last.bottom <= foot.previousElementSibling.getBoundingClientRect().bottom + 0.5
        && foot.getBoundingClientRect().bottom <= column.getBoundingClientRect().bottom + 0.5;
    })()`);
    win.destroy();
  }

  // The chip in the composer.
  for (const [name, query, label] of [['fusion', { mode: 'all' }, "'Auto'"], ['provider', { mode: 'provider' }, "'Auto · ChatGPT only'"]]) {
    const win = await open(query, 'light', 600, 220);
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(150);
    await check(win, `Chip names ${name}`, `[...document.querySelectorAll('[data-model-chip-name]')].some((c) => c.textContent === ${label})`);
    win.destroy();
  }
}).catch((e) => { results.push({ error: String(e), stack: e.stack }); process.exitCode = 1; }).finally(() => {
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(results, null, 2));
  for (const win of windows) if (!win.isDestroyed()) win.destroy();
  // Electron can still hold the profile here on Windows; a failed cleanup must not keep the harness alive.
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { results.push({ leftover: profile }); }
  app.exit(results.some((r) => r.error || r.passed === false) ? 1 : 0);
});
