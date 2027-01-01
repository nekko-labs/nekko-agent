// Real ChatPane with the failed-reply fixture. No daemon, provider or OS input.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const modules = process.env.NEKKO_TEST_MODULES ?? path.resolve(__dirname, '../../../node_modules');
const { PNG } = require(path.join(modules, 'pngjs'));
const { GifWriter, GifReader } = require(path.join(modules, 'omggif'));
const out = process.env.NEKKO_INTEGRATION_OUT;
const baseline = !!process.env.NEKKO_TEST_REVISION;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-chat-recovery-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const report = { revision: process.env.NEKKO_TEST_REVISION ?? 'working tree', checks: [], errors: [], windows: [] };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const light = "document.querySelector('[data-notice-lightweight]')";
const compact = "document.querySelector('[data-notice-compact]')";
const ordinary = "document.querySelector('[data-notice-resume]')";
const sends = "integration.calls().filter(c => c.sendChat).map(c => c.sendChat)";
function writeMotion(frames, file) {
  const pngs = frames.map(frame => PNG.sync.read(frame));
  const { width, height } = pngs[0];
  const rgb = (data, i) => data[i] * 65536 + data[i + 1] * 256 + data[i + 2];
  const counts = new Map();
  for (const { data } of pngs) for (let i = 0; i < data.length; i += 4) {
    const color = rgb(data, i);
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  const palette = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 256).map(([color]) => color);
  while (palette.length < 256) palette.push(0);
  const indices = new Map(palette.map((color, i) => [color, i]));
  const nearest = color => {
    if (indices.has(color)) return indices.get(color);
    let index = 0, best = Infinity;
    for (const [i, candidate] of palette.entries()) {
      const distance = [0, 8, 16].reduce((sum, n) => sum + (((color >> n) & 255) - ((candidate >> n) & 255)) ** 2, 0);
      if (distance < best) { best = distance; index = i; }
    }
    indices.set(color, index);
    return index;
  };
  const bytes = Buffer.alloc(width * height * frames.length * 2);
  const gif = new GifWriter(bytes, width, height, { palette, loop: 0 });
  for (const { data } of pngs) {
    const pixels = Buffer.from(Array.from({ length: width * height }, (_, i) => nearest(rgb(data, i * 4))));
    gif.addFrame(0, 0, width, height, pixels, { delay: 10 });
  }
  const result = bytes.subarray(0, gif.end());
  if (new GifReader(result).numFrames() !== frames.length) throw Error('Incomplete recording');
  fs.writeFileSync(file, result);
}
const notice = "document.querySelector('[role=alert]')";
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const displays = screen.getAllDisplays().map((d) => d.bounds);
  app.on('window-all-closed', () => {});
  try {
    for (const width of [1100, 360]) for (const theme of ['light', 'dark']) {
      const win = new BrowserWindow({ width, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
        x: Math.min(...displays.map((d) => d.x)) - 5000, y: Math.min(...displays.map((d) => d.y)) - 3000,
        title: 'Isolated chat recovery evidence', webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
      try {
        win.on('focus', () => report.errors.push('Fixture took focus'));
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
        const run = (source) => win.webContents.executeJavaScript(source);
        await win.loadFile(path.join(out, 'index.html'));
        await run(`document.documentElement.dataset.theme = '${theme}'; document.fonts.ready.then(() => true)`);
        await sleep(800);
        await run('integration.recovery("normal")');
        await sleep(800);
        const check = async (name, source) => {
          if (!(await run(source))) throw Error(name);
          report.checks.push(name);
        };
        if (!baseline) await check(`${width}/${theme}: three usable recovery choices`, `!!${ordinary} && !!${light} && !!${compact} && ${light}.title.includes('32,000 bytes of prior history') && ${light}.title.includes('including message fields') && !${light}.title.includes('characters') && ${light}.title.includes('Some history may be left out')`);
        const inspected = await run(`(() => { const n = ${notice}; const r = n?.getBoundingClientRect(); return { text: n?.innerText, viewport: [innerWidth, innerHeight], fits: !!r && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight }; })()`);
        const bounds = win.getBounds();
        report.windows.push({ width, theme, bounds, visible: win.isVisible(), focused: win.isFocused(), ...inspected });
        if (!inspected.fits || !inspected.text?.includes('Reply paused') || win.isVisible() || win.isFocused() || displays.some(d => bounds.x + bounds.width > d.x && bounds.x < d.x+d.width && bounds.y+bounds.height > d.y && bounds.y < d.y+d.height)) throw Error('Fixture must be hidden, off-screen and show the paused notice');
        const image = await win.capturePage(undefined, { stayHidden: true });
        if (image.isEmpty()) throw Error('Empty capture');
        fs.writeFileSync(path.join(out, `recovery-${baseline ? 'before' : 'after'}-${width}-${theme}.png`), image.toPNG());
        if (width === 1100 && theme === 'light') {
          await run(`integration.holdSend(); ${ordinary}.click()`);
          await sleep(220);
          const followUp = 'Summarize the remaining checks.';
          await run(`(() => {
            const editor = document.querySelector('.composer [contenteditable]');
            editor.focus();
            document.execCommand('insertText', false, ${JSON.stringify(followUp)});
          })()`);
          await check('Resume is active and the follow-up can be submitted', `${sends}.length === 1 && ${sends}[0].resume && !!document.querySelector('button[title="Add to the queue"]:not(:disabled)')`);
          await run(`document.querySelector('button[title="Add to the queue"]').click()`);
          await sleep(220);
          const queued = `integration.calls().filter(c => c.queuePrompt).map(c => c.queuePrompt)`;
          fs.writeFileSync(path.join(out, `recovery-queue-${baseline ? 'before' : 'after'}.png`), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
          if (!baseline) await check('A follow-up is queued once while Continue is still pending', `JSON.stringify(${queued}) === JSON.stringify([['alpha', ${JSON.stringify(followUp)}]]) && ${sends}.length === 1 && document.querySelector('[data-composer-queue]')?.textContent.includes(${JSON.stringify(followUp)})`);
          await run('integration.finishSend(); integration.recovery("normal")');
          await sleep(350);
        }
        if (!baseline && width === 1100 && theme === 'light') {
          const reset = async (command = 'integration.recovery("normal")') => { await run(command); await sleep(350); };
          const compactCalls = `integration.calls().filter(c => c.compact)`;
          const exactResume = `({sessionId:'alpha', providerId:'fixture', modelId:'fixture-model', text:'', resume:true})`;
          await run(`${light}.click(); ${ordinary}.click(); ${compact}.click()`);
          await sleep(300);
          await check('Lightweight sends exactly one resumed request with the flag and no prompt', `JSON.stringify(${sends}) === JSON.stringify([{...${exactResume}, lightweightRecovery:true}]) && !${compactCalls}.length`);
          await reset();
          await run(`integration.refuseProbe(); ${light}.click()`);
          await sleep(300);
          await check('Unavailable run probe does not send', `!${sends}.length && !!${light} && !${light}.disabled`);
          await reset();
          await run(`integration.refuseSend(); ${light}.click()`);
          await sleep(400);
          await check('Rejected lightweight send keeps interruption available without falling back', `${sends}.length === 1 && !!${light} && !${light}.disabled`);
          await reset();
          const frames = [];
          const frame = async () => frames.push((await win.capturePage({ x: 120, y: 440, width: 860, height: 290 }, { stayHidden: true })).toPNG());
          const startCompact = async () => {
            await run(`${compact}.click(); ${compact}.click(); ${ordinary}.click(); ${light}.click()`);
            await sleep(180);
          };
          for (let i = 0; i < 24; i++) {
            if (i === 4) await run(`${compact}.click(); ${compact}.click(); ${ordinary}.click(); ${light}.click()`);
            if (i === 13) {
              await check('Pending compaction has made no send', `!${sends}.length`);
              await run('integration.resolveCompaction("ok")');
            }
            await frame();
            await sleep(85);
          }
          writeMotion(frames, path.join(out, 'recovery-after-compaction.gif'));
          await check('Recorded compaction resumes', `${sends}.length === 1`);
          await reset();
          await startCompact();
          await check('Compaction calls existing in-place endpoint once and blocks duplicate sends', `JSON.stringify(${compactCalls}) === '[{"compact":["alpha",{"preserveLastTurn":true}]}]' && !${sends}.length && ${ordinary}.disabled && ${light}.disabled && ${notice}.textContent.includes('Compacting before continuing')`);
          fs.writeFileSync(path.join(out, 'recovery-after-compacting.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
          await run('integration.resolveCompaction("ok")');
          await sleep(400);
          await check('Resumes the same chat once, only after compact success; no lightweight flag', `JSON.stringify(${sends}) === JSON.stringify([${exactResume}]) && ${compactCalls}.length === 1`);
          for (const result of ['error', 'wrong-chat', 'unchanged', 'moved', 'changed-in-pane']) {
            await reset();
            await startCompact();
            if (result === 'changed-in-pane') await run("integration.choose({effort:'high'})");
            await sleep(100);
            await run(`integration.resolveCompaction(${JSON.stringify(result)})`);
            await sleep(250);
            await check(`No resume after ${result}`, `!${sends}.length && ${compactCalls}.length === 1 && !!${ordinary} && !${ordinary}.disabled`);
          }
          for (const [mode, kind] of [['normal','claude-code'], ['normal','acp-agent'], ['incognito',null], ['archived',null]]) {
            await reset(`integration.recovery(${JSON.stringify(mode)},${JSON.stringify(kind)})`);
            await check(`${kind ?? mode} does not offer incompatible recovery`, `!${compact} && ${mode === 'incognito' ? `!!${light}` : `!${light}`}`);
          }
          await reset('integration.stopped()');
          await check('Single-turn history is not offered compaction', `!!${light} && !${compact}`);
          await reset();
          await run("integration.choose({modelId:'other-model'})");
          await sleep(200);
          await check('Changed model offers only ordinary Continue with changes', `!${light} && !${compact} && ${ordinary}.textContent.includes('Continue with changes')`);
          await run(`${ordinary}.click()`);
          await sleep(220);
          await check('Ordinary Continue with changes retains its original payload', `${sends}.length === 1 && ${sends}[0].resume && !('lightweightRecovery' in ${sends}[0]) && ${sends}[0].modelId === 'other-model'`);
        }
      } finally { win.destroy(); }
    }
  } catch (e) { report.errors.push(String(e)); }
  fs.writeFileSync(path.join(out, `recovery-${baseline ? 'before' : 'after'}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.on('quit', () => fs.rmSync(profile, { recursive: true, force: true }));
  app.exit(report.errors.length ? 1 : 0);
});
