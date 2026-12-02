// Hidden, non-focusable, off-screen window; never shown over the desktop.
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.NEKKO_EVIDENCE_DIR;
const kind = process.env.NEKKO_EVIDENCE_KIND;
const profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const report = { kind, revision: process.env.NEKKO_EVIDENCE_REVISION, checks: [], errors: [], captures: [] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const card = state => `document.querySelector('[data-state="${state}"] [data-tool-shell-card]')`;

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const left = Math.min(...screen.getAllDisplays().map(d => d.bounds.x));
  const win = new BrowserWindow({
    width: 1100, height: 640, useContentSize: true, frame: false, show: false, focusable: false, skipTaskbar: true,
    x: left - 5000, y: -3000, title: 'Isolated terminal card evidence',
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true },
  });
  win.on('focus', () => report.errors.push('OS focus taken'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = source => win.webContents.executeJavaScript(source, true);
  const capture = async name => {
    await run('document.fonts.ready.then(() => true)');
    const image = await win.capturePage(undefined, { stayHidden: true, stayAwake: true });
    assert(!image.isEmpty(), 'capture has pixels');
    const file = path.join(dir, `${name}.png`);
    fs.writeFileSync(file, image.toPNG());
    report.captures.push({ file, size: image.getSize() });
  };
  try {
    for (const [size, width] of [['wide', 1100], ['narrow', 460]]) {
      win.setContentSize(width, 640);
      await win.loadFile(path.join(dir, 'index.html'), { query: { theme: 'dark' } });
      // Wait for the terminal to receive the fixture's synthetic stream.
      for (let i = 0; i < 60 && !await run(`${card('chatty')}?.querySelector('.xterm-rows')?.textContent.includes('Check 16 passed')`); i++) await sleep(100);
      const metrics = await run(`(() => {
        const quiet = ${card('quiet')};
        const chatty = ${card('chatty')};
        const command = quiet.querySelector('code').parentElement;
        return {
          width: innerWidth,
          quiet: Math.round(quiet.getBoundingClientRect().height),
          chatty: Math.round(chatty.getBoundingClientRect().height),
          liveOutput: chatty.querySelector('[data-shell-xterm]').offsetHeight,
          rows: chatty.querySelectorAll('.xterm-rows > div').length,
          latest: chatty.querySelector('.xterm-rows').textContent.includes('Check 16 passed'),
          silentOutput: quiet.querySelector('[data-shell-xterm]').offsetHeight,
          preview: command.clientHeight,
          lineHeight: parseFloat(getComputedStyle(command).lineHeight),
          full: command.scrollHeight,
          horizontalOverflow: command.scrollWidth > command.clientWidth,
          tabIndex: command.tabIndex,
        };
      })()`);
      report.checks.push({ size, ...metrics });
      // Windows can add its invisible resize border to the hidden viewport.
      assert(Math.abs(metrics.width - width) <= 20, `expected viewport near ${width}px, got ${metrics.width}px`);
      if (kind === 'after') {
        const baseline = JSON.parse(fs.readFileSync(path.join(dir, '..', 'before', 'status.json'), 'utf8'));
        const before = baseline.checks.find(check => check.size === size);
        assert.equal(metrics.width, before.width);
        assert(metrics.liveOutput <= before.liveOutput * 0.5, 'the live output viewport is at most half as tall');
      }
      assert.equal(metrics.silentOutput, 0);
      assert(metrics.latest, 'the latest streamed line is visible');
      await capture(`terminal-card-${kind}-${size}`);
      if (kind !== 'after') continue;
      assert.equal(metrics.rows, 5);
      assert(!metrics.horizontalOverflow);
      assert(metrics.preview <= Math.ceil(metrics.lineHeight * 3) && metrics.full > metrics.preview);
      assert.equal(metrics.tabIndex, 0);
      assert(await run(`(() => {
        const preview = ${card('quiet')}.querySelector('[aria-label="Shell command"]');
        preview.focus();
        preview.scrollTop = preview.scrollHeight;
        return document.activeElement === preview && preview.scrollTop > 0 && preview.textContent.endsWith("'Checks complete'");
      })()`), 'the full command stays accessible in the focusable preview');
      await run(`${card('quiet')}.querySelector('[aria-label="Shell command"]').scrollTop = 0`);
      await run(`${card('chatty')}.querySelector('[aria-label="Open in a panel"]').click()`);
      assert.equal(await run('terminalCardEvidence.panels.at(-1)'), 'agent_s1');
      // Exercise xterm's wheel handler in the isolated renderer, without OS input.
      for (let i = 0; i < 10; i++) {
        await run(`(() => {
          const wheel = new WheelEvent('wheel', { deltaY: -36, bubbles: true, cancelable: true });
          // xterm's wheel adapter prefers Chromium's legacy wheelDeltaY field;
          // constructed DOM events leave it at zero unless supplied explicitly.
          Object.defineProperty(wheel, 'wheelDeltaY', { value: 120 });
          ${card('chatty')}.querySelector('.xterm-screen').dispatchEvent(wheel);
        })()`);
        await sleep(90);
        if (size === 'narrow') await capture(`scroll-${String(i).padStart(2, '0')}`);
      }
      const scrollState = await run(`(() => {
        const term = ${card('chatty')};
        return { text: term.querySelector('.xterm-rows').textContent, slider: term.querySelector('.slider')?.getAttribute('style'), bounds: term.querySelector('.xterm-scrollable-element')?.getBoundingClientRect().toJSON() };
      })()`);
      assert(scrollState.text.includes('Check 1 passed'), `earlier terminal output is reachable with the wheel: ${JSON.stringify(scrollState)}`);
    }
    assert(!win.isFocused());
  } catch (e) {
    report.errors.push(String(e));
  } finally {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2));
    console.log(kind, JSON.stringify({ checks: report.checks, errors: report.errors, captures: report.captures.length }, null, 2));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
