// Hidden Electron evidence for the full Agents panel and the saved transcript.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const before = process.env.NEKKO_REVIEW_BEFORE === '1';
if (!out) throw Error('Use layout-evidence-integration.cjs');
const profile = fs.mkdtempSync(path.join(out, 'profile-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const run = async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_window, _permission, done) => done(false));
  const win = new BrowserWindow({ width: 1280, height: 740, useContentSize: true, show: false, focusable: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const exec = code => win.webContents.executeJavaScript(code, true);
  const check = async (code, label) => {
    for (let i = 0; i < 40; i++) {
      if (await exec(code)) { console.log(label); return; }
      await pause(75);
    }
    throw Error(label);
  };
  const shot = async name => fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
  const hidden = () => { if (win.isVisible() || win.isFocused()) throw Error('Fixture escaped background'); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await check('!!window.layoutFixture', 'Full App loaded');
    await exec(`(async () => {
      const f = window.layoutFixture;
      const settings = await f.bridge.updateSettings({ showTips: false, firstPromptIntroSeen: true });
      f.store.setState({ settings });
      document.querySelector('.zones-intro button[aria-label=Close]')?.click();
      const record = f.records.find(s => s.id === 'b');
      const createdAt = Date.now();
      localStorage.setItem('nekko.replyReview.startedAt', String(createdAt - 10000));
      record.messages = [
        { id: 'u-build', role: 'user', content: 'Find out why the Windows build fails.', createdAt: createdAt - 1000 },
        { id: 'review-first', role: 'assistant', content: 'The Windows build passed after fixing the path separator.', createdAt },
      ];
      f.putCachedSession(record);
      await f.store.getState().refreshSessions();
    })()`);
    const card = "document.querySelector('.agent-chip[title=\"Diagnose failed build\"]')";
    const review = card + `?.querySelector('[aria-label="Needs review"]')`;
    const heading = card + '?.querySelector(".agent-chip-heading")';
    const lead = heading + '?.firstElementChild';
    const chatSecond = lead + '?.nextElementSibling?.hasAttribute("data-chat-intent")';
    const dashed = lead + `?.querySelector('[data-status-icon="check-circle-dashed"]')`;
    const solid = lead + `?.querySelector('[data-status-icon="check-circle"]')`;
    const weight = 'getComputedStyle(' + card + '.querySelector(".agent-chip-heading .truncate")).fontWeight';
    await check('!!' + card, 'Background Done card mounted');
    const cdp = win.webContents.debugger;
    cdp.attach('1.3');
    await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    for (const theme of ['dark', 'light']) {
      await exec(`document.documentElement.dataset.theme = '${theme}'`);
      for (const width of [1280, 360]) {
        win.setContentSize(width, 740);
        await pause(250);
        if (width === 360) await exec("document.querySelector('button[aria-label=\"Open agent list\"][aria-expanded=false]')?.click()");
        await check(card + '?.getBoundingClientRect().width > 0', 'Visible card at ' + theme + '/' + width);
        await check(before ? '!' + review + ' && ' + weight + ' === "600"' : '!!' + dashed + ' && ' + chatSecond + ' && ' + lead + '.style.color === "var(--warning)" && ' + weight + ' === "700"', 'Expected icon and weight at ' + theme + '/' + width);
        await pause(300);
        await shot('review-' + theme + '-' + width);
      }
    }
    win.setContentSize(1280, 740);
    await exec("document.documentElement.dataset.theme = 'dark'");
    await pause(250);
    if (!before) {
      const frames = path.join(out, 'frames');
      fs.mkdirSync(frames, { recursive: true });
      for (let n = 0; n < 24; n++) {
        if (n === 7) await exec(card + '.click()');
        await shot(path.join('frames', String(n).padStart(3, '0')));
        await pause(55);
      }
      await check(`document.querySelector('[data-vt-key="m_review-first"]') !== null`, 'Exact latest reply opens');
      await check('!!' + solid + ' && ' + chatSecond + ' && !' + review + ' && ' + weight + ' === "400"', 'Viewing swaps the leading status to the Done check-circle and restores regular weight');
      await shot('review-cleared');
    }
    hidden();
    cdp.detach();
  } finally { win.destroy(); }
};
app.whenReady().then(run).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
