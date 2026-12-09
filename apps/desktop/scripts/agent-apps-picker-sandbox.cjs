// Real ModelPicker beside saved and installed agent apps (which it must not list), synthetic bridge, hidden isolated Electron window that never takes focus.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run through layout-evidence-integration.cjs');
const profile = path.join(out, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const win = new BrowserWindow({ width: 900, height: 820, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, passed) => { report.checks.push({ name, passed: !!passed }); if (!passed) throw Error(name); };
  const shot = async (name) => { win.webContents.invalidate(); await sleep(150); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1200);
    check('no Agent apps section', await run('!document.querySelector("[data-model-column=\\"agent-apps\\"]") && ![...document.querySelectorAll("[data-provider-heading]")].some((h) => h.textContent === "Agent apps")'));
    const names = await run('[...document.querySelectorAll("[data-model-row] [data-model-name]")].map((n) => n.textContent)');
    check('no agent app is listed as a model', !names.some((n) => ["OpenCode", "Qwen Code", "Hermes Agent", "Copilot CLI"].includes(n)));
    check('a Google AI plan is listed under its own heading', await run('[...document.querySelectorAll("[data-provider-heading]")].some((h) => h.textContent === "Google AI plan")') && names.includes('Antigravity CLI'));
    check('the models are still there', names.includes("Claude Opus 5.5") && names.includes("Qwen3 8B"));
    check('the picker does not ask which apps are installed', await run('window.integration.acpAsked === 0'));
    await shot('picker-dark-desktop');
    for (const [label, width] of [['phone', 380]]) {
      win.setContentSize(width, 820);
      await sleep(350);
      check(`${label}: no horizontal overflow`, await run('document.documentElement.scrollWidth <= innerWidth'));
      await shot(`picker-dark-${label}`);
    }
    win.setContentSize(900, 820);
    await sleep(300);
    // A chat already on an agent app still names it on the chip.
    await run('window.integration.close()');
    await sleep(300);
    check('chip of a chat on an agent app reads the app name', await run('document.querySelector("[data-model-chip-name]")?.textContent === "OpenCode"'));
    await shot('chip-agent-app-chat');
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
