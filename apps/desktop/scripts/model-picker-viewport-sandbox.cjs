const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const stage = process.env.NEKKO_PICKER_STAGE;
const profile = process.env.NEKKO_PICKER_PROFILE;
if (!out || !stage || !profile) throw Error('Run through model-picker-viewport-integration.cjs');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1120, height: 520, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, passed) => report.checks.push({ name, passed: !!passed });
  const capture = async () => {
    win.webContents.invalidate();
    await sleep(100);
    return (await win.capturePage(undefined, { stayHidden: true })).toPNG();
  };
  const shot = async (name) => {
    // Hidden Chromium can return the pre-resize compositor frame on the first capture.
    await capture();
    fs.writeFileSync(path.join(out, `picker-${stage}-${name}.png`), await capture());
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (const [label, width, height] of [['wide', 1120, 520], ['medium', 850, 420], ['narrow', 390, 300], ['short', 390, 166]]) {
      win.setContentSize(width, height);
      await sleep(150);
      const chip = 'document.querySelector("button:has([data-model-chip-name])")';
      if (label === 'narrow') {
        report.chip = await run(`({ rect: ${chip}.getBoundingClientRect().toJSON(), shadow: getComputedStyle(${chip}).boxShadow })`);
        await shot('chip');
      }
      await run(`${chip}.click()`);
      await sleep(250);
      const details = await run(`(() => {
        const popup = document.querySelector('[data-model-picker]');
        const rect = (el) => el.getBoundingClientRect().toJSON();
        const root = rect(popup);
        const list = rect(popup.querySelector('[data-model-columns]'));
        const effort = rect(popup.querySelector('[data-effort-section]'));
        const provider = popup.querySelector('[data-provider-group="openai"]');
        const scrollers = [...popup.querySelectorAll('*')].filter((el) => getComputedStyle(el).overflowY === 'auto' && el.scrollHeight > el.clientHeight);
        return { root, list, effort, width: innerWidth, height: innerHeight, layout: popup.dataset.modelLayout,
          recent: popup.querySelectorAll('[aria-selected="true"]').length === 2, providerSelected: !!provider?.querySelector('[aria-selected="true"]'),
          starredInProvider: provider?.textContent.includes('GPT-6.4-MINI'),
          scrollers: scrollers.map((el) => ({ height: el.clientHeight, content: el.scrollHeight, bottom: rect(el).bottom })) };
      })()`);
      report[label] = details;
      check(`${label}: correct layout`, details.layout === { wide: 'three', medium: 'two', narrow: 'stack', short: 'stack' }[label]);
      check(`${label}: popup and effort stay in the viewport`, details.root.top >= 15 && details.root.bottom <= details.height - 15 && details.effort.bottom <= details.root.bottom && details.list.bottom <= details.effort.top);
      check(`${label}: selected model has both its shortcut and OpenAI row`, details.recent && details.providerSelected);
      check(`${label}: starred model is still in OpenAI`, details.starredInProvider);
      check(`${label}: overflow belongs to bounded scrollers`, details.scrollers.length && details.scrollers.every((el) => el.height > 0 && el.bottom <= details.effort.top));
      await shot(label);
      if (label === 'short' && stage === 'after') {
        const frames = [await capture()];
        const scroller = 'document.querySelector("[data-model-columns]")';
        for (let step = 1; step <= 16; step++) {
          await run(`{ const el = ${scroller}; el.scrollTop = (el.scrollHeight - el.clientHeight) * ${step} / 16; }`);
          frames.push(await capture());
        }
        require('./evidence-gif.cjs')(path.join(out, 'picker-after-short-scroll.gif'), frames, frames.map((_, i) => i === 0 || i === 16 ? 50 : 9));
        check('short: scrolling reaches the last provider model without moving Effort', await run(`(() => {
          const list = ${scroller}.getBoundingClientRect();
          const model = [...document.querySelectorAll('[data-model-name]')].find((el) => el.textContent === 'Local model 4');
          const rect = model?.getBoundingClientRect();
          return rect?.top >= list.top && rect?.bottom <= list.bottom && document.querySelector('[data-effort-section]').getBoundingClientRect().top === ${details.effort.top};
        })()`));
        await shot('short-scrolled');
      }
      await run(`${chip}.click()`);
    }
    report.background = { visible: win.isVisible(), focused: win.isFocused(), bounds: win.getBounds() };
    check('window hidden and unfocused', !report.background.visible && !report.background.focused);
  } catch (e) {
    report.errors.push(String(e.stack || e));
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report.checks), report.errors);
    win.destroy();
    app.exit(report.errors.length || (stage === 'after' && report.checks.some((c) => !c.passed)) ? 1 : 0);
  }
});
