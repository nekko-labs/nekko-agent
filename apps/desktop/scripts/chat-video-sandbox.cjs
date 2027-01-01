// Hidden renderer evidence for videos in a chat: linked recordings that play, expand and
// close, and (NEKKO_VIDEO_WEB=1, with NEKKO_LAYOUT_FRAME_SRC=web) a YouTube link played for
// real. NEKKO_VIDEO_FILES is a comma-separated list of local recordings. Launch through
// layout-evidence-integration.cjs with NEKKO_LAYOUT_SANDBOX=chat-video-sandbox.cjs.
const { app, BrowserWindow, session, screen, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'chat-video-profile'));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const files = (process.env.NEKKO_VIDEO_FILES || '').split(',').filter(Boolean);
const web = process.env.NEKKO_VIDEO_WEB === '1';
const title = (f) => path.basename(f, path.extname(f)).replace(/^motion-/, '').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
const reply = web
  ? 'The clearest walkthrough is [Big Buck Bunny](https://www.youtube.com/watch?v=aqz-KE-bpKQ). For a short one, see [Scout and friends](https://www.tiktok.com/@scout2015/video/6718335390845095173) or [the sleeping cat](https://www.instagram.com/p/fA9uwTtkSN/).'
  : ['Each page was recorded as it moves.', '', ...files.map((f, i) => `- [${title(f)}](/demo/${i}${path.extname(f)})`), '', 'A bigger one, and one that is gone: [Full walkthrough](/demo/big.webm) and [Old take](/demo/gone.webm).'].join('\n');
const report = { checks: [], captures: [], errors: [] };
const check = (name, ok, detail) => { report.checks.push({ name, ok: !!ok, detail }); if (!ok) process.exitCode = 1; };

const preload = path.join(out, 'chat-video-preload.cjs');
fs.writeFileSync(preload, "const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('videoPart', (p, at) => ipcRenderer.invoke('part', p, at));");
ipcMain.handle('part', async (_e, p, at) => {
  const i = /^\/demo\/(\d+)\./.exec(p)?.[1];
  if (p === '/demo/gone.webm') return { state: 'missing' };
  const file = files[i ?? 0];
  if (!file) return { state: 'missing' };
  const bytes = fs.readFileSync(file);
  report.reads = (report.reads || 0) + 1;
  const size = p === '/demo/big.webm' ? 1_400_000_000 : bytes.length;
  return { state: 'ok', mime: 'video/webm', size, modified: 1, bytesBase64: bytes.subarray(at, at + 200_000).toString('base64') };
});

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !(web && /^https:/.test(d.url)) && !/^(file:|data:|blob:|devtools:|about:)/.test(d.url) }));
  // The app's own rule (main/embedReferrer.ts), which this harness has no main process for.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/embed/*', 'https://www.tiktok.com/player/*'] }, (d, done) => done({ requestHeaders: { ...d.requestHeaders, Referer: 'https://dev.nekkolabs.nekkoagent/' } }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  session.defaultSession.on('will-download', (event) => event.preventDefault());
  const displays = screen.getAllDisplays();
  const win = new BrowserWindow({ width: 1280, height: 1000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: Math.min(...displays.map((d) => d.bounds.x)) - 1700, y: -1500, webPreferences: { preload, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.setAudioMuted(true);
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const until = async (code, ms = 15000) => { for (let t = 0; t < ms; t += 100) { if (await run(code)) return true; await wait(100); } return false; };
  win.on('focus', () => report.errors.push('Window received focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const shot = async (name) => {
    win.webContents.invalidate(); await wait(300);
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const theme = async (name) => { await run(`document.documentElement.dataset.theme = '${name}'`); await wait(500); };
  // Frames at the pace they come, joined into a webm by the page's own recorder.
  const record = async (name, steps) => {
    // The app holds its loops still while another app is in front, as a hidden window always is.
    await run("document.documentElement.removeAttribute('data-app-inactive'); layoutFixture.store.setState({ toasts: [] })");
    const frames = []; let on = true;
    const loop = (async () => { while (on) { const t = Date.now(); frames.push({ t, png: (await win.capturePage(undefined, { stayHidden: true })).resize({ width: 900 }).toJPEG(88).toString('base64') }); await wait(Math.max(0, 33 - (Date.now() - t))); } })();
    for (const [act, pause] of steps) { await act(); await wait(pause); }
    on = false; await loop;
    const maker = new BrowserWindow({ show: false, focusable: false, webPreferences: { sandbox: true, backgroundThrottling: false } });
    await maker.loadURL('data:text/html,<canvas></canvas>');
    const size = (await win.capturePage(undefined, { stayHidden: true })).resize({ width: 900 }).getSize();
    await maker.webContents.executeJavaScript(`window.f = []; document.querySelector('canvas').width = ${size.width}; document.querySelector('canvas').height = ${size.height}; 0`);
    for (const f of frames) await maker.webContents.executeJavaScript(`new Promise((r) => { const i = new Image(); i.onload = () => { f.push({ i, t: ${f.t} }); r(0); }; i.src = 'data:image/jpeg;base64,${f.png}'; })`);
    const data = await maker.webContents.executeJavaScript(`(async () => { const c = document.querySelector('canvas'), x = c.getContext('2d'); const rec = new MediaRecorder(c.captureStream(60), { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 6e6 }); const parts = []; rec.ondataavailable = (e) => parts.push(e.data); rec.start(); const t0 = f[0].t, s = performance.now(); for (const k of f) { const d = k.t - t0 - (performance.now() - s); if (d > 0) await new Promise((r) => setTimeout(r, d)); x.drawImage(k.i, 0, 0); } await new Promise((r) => setTimeout(r, 200)); await new Promise((r) => { rec.onstop = r; rec.stop(); }); const b = new Uint8Array(await new Blob(parts).arrayBuffer()); let o = ''; for (let i = 0; i < b.length; i += 32768) o += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(o); })()`);
    // Every sixth frame on one sheet, to read the motion without playing it.
    const sheet = await maker.webContents.executeJavaScript(`(() => { const k = f.filter((_, i) => i % 6 === 0), w = 300, h = Math.round(w * f[0].i.height / f[0].i.width), c = document.createElement('canvas'); c.width = w * 8; c.height = h * Math.ceil(k.length / 8); const x = c.getContext('2d'); k.forEach((v, i) => x.drawImage(v.i, (i % 8) * w, Math.floor(i / 8) * h, w, h)); return c.toDataURL('image/jpeg', 0.85).split(',')[1]; })()`);
    fs.writeFileSync(path.join(out, `${name}-frames.jpg`), Buffer.from(sheet, 'base64'));
    fs.writeFileSync(path.join(out, `${name}.webm`), Buffer.from(data, 'base64')); maker.destroy(); report.captures.push(`${name}.webm (${frames.length} frames)`);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    // The page hears focus moves as in a window in front, which this one never is.
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    assert(await until('!!window.layoutFixture && !!document.querySelector("[data-command-wall]")'), 'fixture');
    const open = async (text, edition) => {
      await run(`(() => {
        const f = window.layoutFixture;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        f.bridge.readVideoPart = (p, at) => window.videoPart(p, at);
        f.bridge.listDir = async () => [];
        f.bridge.getAppInfo = async () => ({ version: '0', edition: ${JSON.stringify(edition)} });
        const s = f.records[0];
        s.messages = [{ id: 'u1', role: 'user', content: ${JSON.stringify(web ? 'Find me a good walkthrough video.' : 'Record each settings page moving.')}, createdAt: Date.now() - 60000 }, { id: 'a1', role: 'assistant', content: ${JSON.stringify(text)}, createdAt: Date.now() - 30000 }];
        f.putCachedSession(s); f.store.getState().openChatPane(s.id);
        const st = f.store.getState(); f.store.setState({ settings: { ...st.settings, commandWall: { ...(st.settings.commandWall || {}), dock: { show: false } } } });
      })()`);
      await wait(500);
      await run(`[...document.querySelectorAll('button,[role="button"],a,[tabindex]')].find((e) => e.textContent.includes('Persist qu'))?.click()`);
    };
    await open(reply, 'desktop');
    if (web) {
      assert(await until('!!document.querySelector(\'.md-link-card button\')'), 'links');
      await wait(2500);
      check('nothing is loaded before Play', await run('!document.querySelector("[data-video-frame]")'));
      await shot('web-links');
      const frame = (host) => win.webContents.mainFrame.frames.find((f) => f.url.includes(host));
      for (const [i, host, name] of [[0, 'youtube', 'youtube'], [1, 'tiktok', 'tiktok'], [2, 'instagram', 'instagram']]) {
        await run(`document.querySelectorAll('.md-link-card button')[${i}].click()`);
        await wait(9000);
        const state = await frame(host).executeJavaScript('(() => { const v = document.querySelector("video"); return v && { at: v.currentTime, paused: v.paused }; })()');
        check(`${name} ${name === 'instagram' ? 'shows' : 'plays'}`, name === 'instagram' ? state : state?.at > 0 && !state.paused, state);
        await run('document.querySelector("[data-video-embed]").scrollIntoView({ block: "center" })');
        await shot(`web-${name}`);
        if (name === 'youtube') {
          await run('document.querySelector("[data-video-expand]").click()'); await wait(1200);
          const after = await frame(host).executeJavaScript('document.querySelector("video").currentTime');
          check('expanding goes on from where it was', after > state.at, [state.at, after]);
          await shot('web-youtube-expanded');
          // With the focus in the site's player the page hears no keys; leaving it leads to Close, not to the chat behind.
          await run('document.querySelector("[data-video-frame]").focus()');
          check('the player can have the focus', await run('document.activeElement?.tagName === "IFRAME"'));
          await run('document.querySelector(".md-link-card a").focus()');
          check('leaving the player leads to Close', await run('document.activeElement?.hasAttribute("data-video-close")'), await run('document.activeElement?.outerHTML.slice(0, 80) + document.hasFocus()'));
          await run('document.querySelector("[data-video-close]").click()'); await wait(600);
          check('closed again, still playing', await frame(host).executeJavaScript('!document.querySelector("video").paused'));
        }
        await run('document.querySelector("[data-video-embed] [aria-label=\\"Close video\\"]").click()'); await wait(300);
      }
    } else {
      assert(await until('document.querySelectorAll("[data-video-play]").length > 1'), 'cards');
      await wait(2000);
      check('nothing is read before Play', !report.reads, report.reads);
      for (const t of ['dark', 'light']) { await theme(t); await shot(`rest-${t}`); }
      await theme('dark');
      await run('document.querySelectorAll("[data-video-play]").forEach((b) => b.click())');
      await run('document.querySelector("[data-video-card]").scrollIntoView({ block: "start" })');
      check('every recording is ready', await until(`document.querySelectorAll('[data-video-state="ready"] video').length === ${files.length}`), await run('[...document.querySelectorAll("[data-video-state]")].map((e) => e.dataset.videoState)'));
      check('Play starts them', await until('[...document.querySelectorAll("[data-video-card] video")].every((v) => !v.paused || v.ended)'));
      check('each has a length', await until('[...document.querySelectorAll("[data-video-card] video")].every((v) => Number.isFinite(v.duration) && v.duration > 0)'), await run('[...document.querySelectorAll("[data-video-card] video")].map((v) => v.duration)'));
      await run('document.querySelectorAll("[data-video-card] video").forEach((v) => { v.pause(); v.currentTime = 0; })');
      await wait(2000);
      for (const t of ['dark', 'light']) { await theme(t); await shot(`cards-${t}`); }
      await theme('dark');
      await record('motion-expand', [
        [() => run('document.querySelectorAll("[data-video-card] video")[3].play()'), 1400],
        [() => run('document.querySelectorAll("[data-video-expand]")[3].click()'), 2600],
        [() => run('document.querySelector("[data-video-close]").click()'), 1200],
      ]);
      const vid = 'document.querySelector("[data-video-card] video")';
      await run(`${vid}.play()`); await wait(800);
      const before = await run(`${vid}.currentTime`);
      await run('document.querySelector("[data-video-expand]").focus(); document.querySelector("[data-video-expand]").click()');
      const width = () => run('Math.round(document.querySelector("[data-video-card] .video-stage-picture").getBoundingClientRect().width)');
      const widths = [await width()]; for (let i = 0; i < 5; i++) { await wait(60); widths.push(await width()); }
      await wait(400); widths.push(await width());
      check('it grows from its card', widths[0] < widths.at(-1), widths);
      check('the same player goes on', await run(`${vid}.currentTime`) > before && !await run(`${vid}.paused && !${vid}.ended`));
      check('it is in the top layer', await run('document.querySelector(".video-stage[data-expanded]").matches(":popover-open")'));
      check('Close has the focus', await run('document.activeElement?.hasAttribute("data-video-close")'));
      await shot('expanded-dark'); await theme('light'); await shot('expanded-light'); await theme('dark');
      await run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))'); await wait(500);
      check('Escape returns it to the chat', !await run('!!document.querySelector(".video-stage[data-expanded]")') && await width() === widths[0], await width());
      check('the focus returns to Expand', await run('document.activeElement?.hasAttribute("data-video-expand")'));
      await run('document.querySelector("[data-video-open-file]").scrollIntoView({ block: "center" })'); await shot('big-and-missing');
      check('one too big offers the file itself', await run('document.body.innerText.includes("over 1 GB")'));
      check('a missing one says so', await run('document.body.innerText.includes("File not found")'));
      win.setContentSize(400, 900); await wait(800); await run('document.querySelector("[data-video-card]")?.scrollIntoView({ block: "center" })'); await shot('narrow');
      check('nothing is wider than a narrow window', await run('[...document.querySelectorAll("[data-video-card]")].every((e) => e.getBoundingClientRect().right <= innerWidth)'));
      // One recording alone takes the whole row, and no more than the chat is wide.
      const again = async (text, edition) => {
        await win.loadFile(path.join(out, 'index.html'));
        assert(await until('!!window.layoutFixture && !!document.querySelector("[data-command-wall]")'), 'fixture again');
        await open(text, edition); await theme('dark');
        assert(await until('document.querySelectorAll("[data-video-play]").length === 1'), 'one card');
      };
      await again('Here it is: [Fleet](/demo/0.webm)', 'desktop');
      const room = '(() => { const c = document.querySelector("[data-video-card]"), g = c.parentElement; return [c.getBoundingClientRect().width, g.clientWidth, g.scrollWidth, c.getBoundingClientRect().right, innerWidth]; })()';
      const [card, row, scroll, right, view] = await run(room);
      check('a recording alone fits a narrow chat', card <= row && scroll <= row && right <= view, [card, row, scroll, right, view]);
      await shot('one-narrow');
      win.setContentSize(1280, 900); await wait(600); await shot('one-wide');
      // A browser can't hand a file to the computer's player, so it says where that works.
      await again('The whole thing: [Full walkthrough](/demo/big.webm)', 'web');
      await run('document.querySelector("[data-video-play]").click()');
      check('the browser points to the desktop app', await until('document.body.innerText.includes("Open this chat in the desktop app")') && !await run('!!document.querySelector("[data-video-open-file]")'));
      await shot('browser-too-big');
    }
  } catch (error) { report.errors.push(String(error?.stack ?? error)); process.exitCode = 1; }
  fs.writeFileSync(path.join(out, web ? 'chat-video-web.json' : 'chat-video.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks, errors: report.errors.slice(0, 6) }, null, 1));
  app.exit(process.exitCode || 0);
});
