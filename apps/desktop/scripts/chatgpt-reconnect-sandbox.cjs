// NEKKO_LAYOUT_SANDBOX=chatgpt-reconnect-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const before = process.env.NEKKO_CHATGPT_BASELINE === '1';
app.commandLine.appendSwitch('force-device-scale-factor', '1');
useProfile(app, fs.mkdtempSync(path.join(out, 'run-')), { sessionData: true });
const report = { checks: [], captures: [], errors: [] };
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1100, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const wait = async (name, s) => {
    for (let i = 0; i < 70; i++) {
      if (await run(s)) { report.checks.push(name); return; }
      await sleep(80);
    }
    throw Error(name);
  };
  const shot = async (name) => {
    await sleep(250);
    const file = path.join(out, name + '-' + (before ? 'before' : 'after') + '.png');
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const row = 'document.querySelector(\'[data-account-row="gpt-plan"]\')';
  const modelsRecovery = 'document.querySelector("[data-models-chatgpt-reconnect]")';
  const chatRecovery = 'document.querySelector("[data-chatgpt-reconnect]")';
  const mount = async (surface, scenario = 'rejected') => {
    await run('layoutFixture.showChatGptRecovery(...' + JSON.stringify([surface, scenario, before]) + ')');
    await wait('mounted ' + surface + ' ' + scenario, surface === 'models' ? '!!' + row : '!!document.querySelector(".composer")');
    await sleep(400);
  };
  const press = (label, where = 'document') => run('Array.from(' + where + '.querySelectorAll("button")).find(b => (b.getAttribute("aria-label") || b.textContent.trim()) === ' + JSON.stringify(label) + ' && !b.disabled).click()');
  const oauth = async () => {
    await wait('OAuth invoked once for ChatGPT', 'layoutFixture.chatGptActions.started.join() === "chatgpt"');
    await run('layoutFixture.completeChatGpt()');
    await wait('saved the rejected provider, not the alternate', "layoutFixture.chatGptActions.saved.length === 1 && layoutFixture.chatGptActions.saved[0].id === 'gpt-plan' && layoutFixture.chatGptActions.saved[0].tokenKey === 'chatgpt:fixture'");
  };
  const typeAndSend = async () => {
    await run("(() => { const editor = document.querySelector('.composer [contenteditable], .composer textarea'); editor.focus(); document.execCommand('insertText', false, 'Test the selected account'); })()");
    await wait('one synthetic prompt in the composer', "[...document.querySelectorAll('.composer [contenteditable], .composer textarea')].some(e => (e.value ?? e.textContent) === 'Test the selected account')");
    await press('Send');
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await wait('real renderer fixture loaded', '!!window.layoutFixture');
    await mount('models');
    await run(row + ".querySelector('button[aria-expanded]').click()");
    await wait('account details expanded', row + ".querySelector('button[aria-expanded]').getAttribute('aria-expanded') === 'true'");
    await wait('Models distinguishes signed-in metadata from rejected auth', before ? row + ".textContent.includes('Offline') && !" + modelsRecovery : '!!' + modelsRecovery + ' && ' + row + ".textContent.includes('Reconnect')");
    await shot('models');
    if (!before) {
      await press('Reconnect ChatGPT', modelsRecovery);
      await oauth();
      await wait('Models recovers to Connected', '!' + modelsRecovery + ' && ' + row + ".textContent.includes('Connected')");
      await shot('models-recovered');
    }
    await mount('chat');
    await typeAndSend();
    await wait('new chat stays open when its catalog is rejected', 'layoutFixture.chatGptActions.sent.length === 0 && !!document.querySelector(".composer")');
    await wait('new chat offers recovery, not an alternate provider', before ? '!' + chatRecovery + " && document.body.textContent.includes('No models on this account')" : '!!' + chatRecovery);
    await shot('new-chat');
    if (!before) {
      await press('Reconnect ChatGPT', chatRecovery);
      await press('Sign in with ChatGPT', chatRecovery);
      await oauth();
      await wait('reconnect clears the prompt without automatically sending', '!' + chatRecovery + ' && layoutFixture.chatGptActions.sent.length === 0');
      for (const scenario of ['outage', 'disabled', 'alternate']) {
        await mount('chat', scenario);
        await wait(scenario + ' does not prompt reconnect', '!' + chatRecovery + ' && layoutFixture.chatGptActions.started.length === 0');
      }
      await typeAndSend();
      await wait('explicit OpenAI API choice stays explicit', "layoutFixture.chatGptActions.sent[0]?.providerId === 'api'");
    }
    await mount('chat', 'on-send');
    await typeAndSend();
    await wait('first send uses the selected ChatGPT provider and shows its auth error', "layoutFixture.chatGptActions.sent[0]?.providerId === 'gpt-plan' && document.body.textContent.includes('Sign-in expired')");
    await shot('first-send');
    if (!before) {
      await press('Sign in again');
      await press('Sign in with ChatGPT');
      await oauth();
      await wait('first-send reconnect does not resend automatically', 'layoutFixture.chatGptActions.sent.length === 1');
    }
    report.background = { visible: win.isVisible(), focusable: win.isFocusable(), bounds: win.getBounds() };
    if (report.background.visible || report.background.focusable) throw Error('Expected a hidden, non-focusable window');
  } catch (e) {
    report.failure = String(e.stack || e);
    report.lastText = await run('document.body.innerText').catch(() => null);
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  app.exit(report.failure || report.errors.length ? 1 : 0);
});
