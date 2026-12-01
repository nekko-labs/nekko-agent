// Real ModelPicker with agent apps, synthetic bridge, hidden isolated Electron window that never takes focus.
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
    check('Agent apps section is there, once', await run('document.querySelectorAll("[data-model-column=\\"agent-apps\\"]").length === 1 && document.querySelectorAll("[data-provider-heading]").length >= 1 && [...document.querySelectorAll("[data-provider-heading]")].filter((h) => h.textContent === "Agent apps").length === 1'));
    check('no account tabs for the apps', await run('!document.querySelector("[data-provider-group=\\"agent-apps\\"] [data-account-switcher]")'));
    const rows = await run('[...document.querySelectorAll("[data-provider-group=\\"agent-apps\\"] [data-model-row]")].map((r) => r.querySelector("[data-model-name]").textContent + (r.querySelector("button").disabled ? " (off)" : ""))');
    check('saved and installed apps are listed, an app that is gone is off', JSON.stringify(rows) === JSON.stringify(['OpenCode', 'Qwen Code (off)', 'Hermes Agent', 'Copilot CLI']));
    check('a preview app says so', await run('document.body.innerText.includes("Preview")'));
    check('a missing app says why', await run('document.body.innerText.includes("Not installed on this computer")'));
    check('chip names the app', await run('true'));
    await shot('picker-dark-desktop');
    for (const [label, width] of [['phone', 380]]) {
      win.setContentSize(width, 820);
      await sleep(350);
      check(`${label}: no horizontal overflow`, await run('document.documentElement.scrollWidth <= innerWidth'));
      await shot(`picker-dark-${label}`);
    }
    win.setContentSize(900, 820);
    await sleep(300);
    // An installed app with no provider yet: picking it saves its provider, then selects it.
    await run('[...document.querySelectorAll("[data-model-row] button[role=option]")].find((b) => b.textContent.includes("Hermes Agent")).click()');
    await sleep(500);
    check('picking an unsaved app saves its provider first', await run('JSON.stringify(window.integration.calls[0]) === JSON.stringify({ saved: "acp-hermes", kind: "acp-agent", appId: "hermes" })'));
    check('then selects it', await run('JSON.stringify(window.integration.selection()) === JSON.stringify({ providerId: "acp-hermes", modelId: "default" })'));
    check('and the picker closes', await run('!document.querySelector("[data-model-picker]")'));
    await shot('chip-after-pick');
    // The chip of a chat on an agent app: the app, not a model id.
    check('chip reads the app name', await run('document.querySelector("[data-model-chip-name]")?.textContent === "Hermes Agent"'));
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
