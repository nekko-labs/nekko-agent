// Two people editing one shared file together (#2751): the owner's app and an editor's app in two hidden
// windows, through the real Nekko Cloud service on this machine (shared-live-server.mjs), so the sealing,
// the room, the roles and the stored versions are all real. Then a dropped connection, access lowered
// mid-session, and someone who may only look. NEKKO_LIVE_OFF=1 leaves the switch off: the "before" shots.
// Launch: NEKKO_LAYOUT_SANDBOX=shared-live-sandbox.cjs node layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const OFF = !!process.env.NEKKO_LIVE_OFF;
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { off: OFF, checks: {}, errors: [], captures: [], offMachine: [], sockets: 0, plain: 0 };
const NAME = 'launch-plan.md';
const TEXT = '# Launch plan\n\nWe launch on September 18.\n\n## Before launch\n\n- Write the announcement\n- Record the demo\n- Ask three customers for a quote\n\n## On the day\n\n- Post at 9:00\n- Answer questions until noon\n';
const ownPath = `/work/shop/${NAME}`;

app.whenReady().then(async () => {
  const server = cp.spawn(process.env.NEKKO_NODE || 'node', [path.join(__dirname, 'shared-live-server.mjs')], { env: { ...process.env, NEKKO_LIVE_FILE: JSON.stringify({ name: NAME, type: 'text/markdown', text: TEXT }) }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const cloud = JSON.parse(await new Promise((resolve, reject) => { let s = ''; server.stdout.on('data', d => { s += d; if (s.includes('\n')) resolve(s.split('\n')[0]); }); server.on('exit', () => reject(Error('The service stopped'))); }));
  const copyPath = `/data/shared-with-you/${cloud.id}/${NAME}`;
  const api = async (who, method, p, body) => (await fetch(cloud.base + p, { method, headers: { authorization: `Bearer ${cloud.people[who].token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) })).json().catch(() => null);
  // Only this file's own page and the service on this machine.
  const page = path.join(out, 'index.html');
  fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace("connect-src 'none'", `connect-src ${cloud.base} ${cloud.base.replace('http', 'ws')}`));
  const guard = (s) => {
    s.webRequest.onBeforeRequest((d, done) => {
      const ok = /^(file:|data:|blob:|devtools:|about:)/.test(d.url) || d.url.startsWith(cloud.base) || d.url.startsWith(cloud.base.replace('http', 'ws'));
      if (d.url.startsWith('ws:')) report.sockets++;
      for (const part of d.uploadData ?? []) if (part.bytes && /announcement|September|customers/.test(part.bytes.toString())) report.plain++;
      if (!ok) report.offMachine.push(d.url);
      done({ cancel: !ok });
    });
    // The app asks from its main process; here the page does, so it may read this one service's answers.
    s.webRequest.onHeadersReceived({ urls: [`${cloud.base}/*`] }, (d, done) => done({
      responseHeaders: { ...Object.fromEntries(Object.entries(d.responseHeaders ?? {}).filter(([k]) => !/^access-control-/i.test(k))), 'access-control-allow-origin': ['*'], 'access-control-allow-headers': ['authorization, content-type'], 'access-control-allow-methods': ['GET, POST, PUT, DELETE'] },
      ...(d.method === 'OPTIONS' ? { statusLine: 'HTTP/1.1 204 No Content' } : {}),
    }));
    s.setPermissionRequestHandler((_w, _p, done) => done(false));
  };
  const windows = [];
  async function person(who, role) {
    const part = session.fromPartition(`live-${who}`);
    guard(part);
    const win = new BrowserWindow({ width: 860, height: 640, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { session: part, offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    windows.push(win);
    win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(`${who}: ${e.message}`); });
    win.on('focus', () => report.errors.push('Window took focus'));
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const run = source => win.webContents.executeJavaScript(source);
    const until = async (source, what = source, ms = 15000) => { for (let t = 0; t < ms; t += 50) { if (await run(source)) return; await sleep(50); } throw Error(`${who}: never ${what}`); };
    const area = `document.querySelector('[data-artifacts-view] section textarea')`;
    const row = `[...document.querySelectorAll('[data-artifact-row]')].find(b => b.textContent.includes('Launch plan'))`;
    await win.loadFile(page);
    await until('!!window.layoutFixture', 'loaded');
    await sleep(400);
    await win.webContents.insertCSS('.toast-item{animation:none!important;opacity:1!important;transform:none!important}');
    const own = role === 'owner';
    await run(`(() => {
      document.querySelector('.zones-intro button[aria-label="Close"]')?.click();
      localStorage.setItem('nekko.libraryIntroSeen', '1'); localStorage.setItem('nekko.libraryLayout', 'list');
      localStorage.removeItem('nekko.libraryCollapsed'); localStorage.removeItem('library:index:v1');
      ${own ? `localStorage.setItem('nekko.shares.v1', ${js(JSON.stringify({ [ownPath]: { id: cloud.id, key: cloud.key, revision: 1, digest: cloud.digest, updatedAt: new Date().toISOString() } }))});` : `localStorage.removeItem('nekko.shares.v1');`}
      const f = layoutFixture, chat = f.records[0], now = Date.now();
      f.records.forEach(r => { r.messages = []; f.putCachedSession(r); });
      chat.title = 'Launch plan';
      chat.messages = [{ id: 'q', role: 'user', content: 'Hello.', createdAt: now - 4000 }, { id: 'a', role: 'assistant', content: ${own ? `'Here it is: [Launch plan](${ownPath})'` : `'Hi.'`}, createdAt: now - 3000 }];
      chat.updatedAt = now; f.putCachedSession(chat);
      f.files = { ${js(own ? ownPath : copyPath)}: ${js(TEXT)} };
      f.copies = ${own ? '[]' : `[{ id: ${js(cloud.id)}, key: ${js(cloud.key)}, revision: 1, role: ${js(role)}, sent: ${js(cloud.digest)}, name: ${js(NAME)}, path: ${js(copyPath)}, savedAt: now - 86400e3 }]`};
      f.bridge.listComments = async () => [];
      f.bridge.listDir = async (p) => (p === '/work/shop' ? [{ name: ${js(NAME)}, path: ${js(ownPath)}, dir: false }] : []);
      f.bridge.readFile = async (p) => ({ content: f.files[p.replaceAll('\\\\', '/')] ?? '', truncated: false, binary: false });
      f.bridge.writeFile = async (p, t) => { f.files[p.replaceAll('\\\\', '/')] = t; };
      f.bridge.listSharedCopies = async () => f.copies.map(c => ({ ...c }));
      f.bridge.saveSharedCopy = async (id, name, bytes, meta) => { f.files[f.copies[0].path] = new TextDecoder().decode(bytes); Object.assign(f.copies[0], meta, { name, savedAt: Date.now() }); return f.copies[0].path; };
      f.calls = [];
      // Kept so the page can lose its connection later.
      f.sockets = []; const Socket = window.WebSocket;
      window.WebSocket = class extends Socket { constructor(...a) { super(...a); f.sockets.push(this); } };
      f.bridge.cloudApi = async (method, p, body) => {
        f.calls.push(method + ' ' + p);
        const r = await fetch(${js(cloud.base)} + p, { method, headers: { authorization: 'Bearer ' + ${js(cloud.people[who].token)}, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
        const answer = r.status === 204 ? null : await r.json();
        if (!r.ok) throw new Error(answer?.error ?? String(r.status));
        return answer;
      };
      f.store.setState({ settings: { ...f.store.getState().settings, theme: 'light' } }); f.store.getState().applyTheme();
      f.store.getState().refreshSessions(); f.store.getState().setView('artifacts');
    })()`);
    await until(`!!${row}`, 'listed the file');
    await run(`${row}.click()`);
    await until(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Source')`, 'opened the file');
    // A newer version found on opening starts the pane over in Preview, so ask until the source shows.
    await sleep(800);
    await until(`(() => { if (${area}) return true; [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Source')?.click(); return false; })()`, 'showed the source');
    await run(`document.querySelector('[data-library-full]')?.getAttribute('aria-pressed') === 'false' && document.querySelector('[data-library-full]').click(); layoutFixture.store.setState({ toasts: [] })`);
    return {
      win, run, until, area,
      text: () => run(`${area}.value`),
      file: () => run(`layoutFixture.files[${js(own ? ownPath : copyPath)}]`),
      live: () => until(`document.querySelector('[data-live]')?.dataset.live === 'live'`, 'live'),
      /** Types as a person does: at the caret, one character at a time. */
      caret: (after, select = 0) => run(`(() => { const t = ${area}; t.focus(); const i = t.value.indexOf(${js(after)}) + ${after.length}; t.setSelectionRange(i, i + ${select}); t.dispatchEvent(new Event('focusin', { bubbles: true })); t.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`),
      key: (ch) => run(`(() => { const t = ${area}; const [s, e] = [t.selectionStart, t.selectionEnd]; const v = t.value.slice(0, s) + ${js(ch)} + t.value.slice(e); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, v); t.setSelectionRange(s + ${ch.length}, s + ${ch.length}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`),
      press: (key, shift = false) => run(`${area}.dispatchEvent(new KeyboardEvent('keydown', { key: ${js(key)}, ctrlKey: true, shiftKey: ${shift}, bubbles: true }))`),
    };
  }
  const shot = async (p, name) => { p.win.webContents.invalidate(); await sleep(350); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await p.win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const check = (ok, label) => { report.checks[label] = !!ok; if (!ok) throw Error(label); };
  const both = async (what, ...all) => { let texts; for (let t = 0; t < 10000; t += 50) { texts = await Promise.all(all.map(p => p.text())); if (texts.every(x => x === texts[0]) && what(texts[0])) return texts[0]; await sleep(50); } throw Error('Not the same text: ' + JSON.stringify(texts)); };
  // Both windows side by side, a frame each 80 ms, while `run` plays.
  const frames = path.join(out, 'frames'); fs.rmSync(frames, { recursive: true, force: true }); fs.mkdirSync(frames, { recursive: true });
  let n = 0;
  async function film(people, run) {
    let on = true;
    const roll = (async () => { while (on) { const at = String(n++).padStart(4, '0'); const at0 = Date.now(); await Promise.all(people.map(async (p, i) => { p.win.webContents.invalidate(); fs.writeFileSync(path.join(frames, `${'ab'[i]}-${at}.png`), (await p.win.capturePage(undefined, { stayHidden: true })).toPNG()); })); await sleep(Math.max(0, 80 - (Date.now() - at0))); } })();
    await run(); await sleep(500); on = false; await roll;
  }
  try {
    const sam = await person('sam', 'owner'), dana = await person('dana', 'editor');
    if (OFF) {
      await sleep(2500);
      await sam.caret('September 18'); await dana.caret('Record the demo');
      await dana.key('!'); await sleep(1500);
      await shot(sam, '1-owner'); await shot(dana, '2-editor');
      check(!await sam.run(`!!document.querySelector('[data-live]')`) && !await dana.run(`!!document.querySelector('[data-live]')`), 'nothing-shows-while-off');
      check(report.sockets === 0, 'nothing-connects-while-off');
      check(!(await sam.text()).includes('demo!'), 'files-stay-separate-until-saved');
      report.success = true;
      return;
    }
    await sam.live(); await dana.live();
    await sam.until(`document.querySelector('[data-live-people]')?.getAttribute('aria-label').includes('Dana Reyes')`, 'saw Dana');
    await film([sam, dana], async () => {
      await sam.caret('September 18'); await sleep(300);
      await dana.caret('- Record the demo'); await sleep(500);
      const a = ' at noon', b = ' with Priya';
      for (let i = 0; i < 11; i++) { if (a[i]) await sam.key(a[i]); await dana.key(b[i]); await sleep(90); }
      await sleep(300);
      await dana.caret('- Ask ', 'three customers'.length); await sleep(500);
    });
    const text = await both(t => t.includes('September 18 at noon.') && t.includes('demo with Priya'), sam, dana);
    check(text === TEXT.replace('September 18', 'September 18 at noon').replace('the demo', 'the demo with Priya'), 'both-edits-in-one-text');
    check(await sam.run(`!!document.querySelector('[data-live-caret="Dana Reyes"]')`) && await dana.run(`!!document.querySelector('[data-live-caret="Owner"]')`), 'each-sees-the-others-caret');
    await dana.caret('- Ask ', 'three customers'.length); await sleep(250);
    await shot(sam, '1-owner'); await shot(dana, '2-editor');
    // Undo takes back this side's words only.
    await sam.press('z');
    await both(t => !t.includes('at noon') && t.includes('with Priya'), sam, dana);
    check(true, 'undo-leaves-the-others-words');
    await sam.press('z', true);
    await both(t => t.includes('at noon'), sam, dana);
    for (let t = 0; t < 5000 && !((await sam.file()) === text && (await dana.file()) === text); t += 100) await sleep(100);
    check((await sam.file()) === text && (await dana.file()) === text, 'both-files-have-everything');
    await sam.press('s'); await dana.press('s'); await sleep(800);
    const after = await api('sam', 'GET', `/v1/shares/${cloud.id}`);
    check(after.revision === 2, 'one-stored-version-for-both');
    check(!(await sam.run(`layoutFixture.calls.filter(c => c.startsWith('PUT')).length`)) !== !(await dana.run(`layoutFixture.calls.filter(c => c.startsWith('PUT')).length`)), 'only-one-app-stores');

    // Someone who may only look.
    const ben = await person('ben', 'viewer');
    await ben.live();
    await sam.caret('until noon'); await sam.key(' sharp');
    await both(t => t.includes('noon sharp'), sam, dana, ben);
    check(await ben.run(`${ben.area}.readOnly`), 'a-viewer-cannot-type');
    await shot(ben, '3-viewer');

    // Dana loses the connection, types on, and comes back.
    await dana.run(`(() => { const f = layoutFixture; f.api = f.bridge.cloudApi; f.bridge.cloudApi = async () => { throw new Error('offline'); }; f.sockets.at(-1).close(); })()`);
    await dana.until(`document.querySelector('[data-live]')?.dataset.live === 'offline'`, 'offline', 70000);
    await dana.caret('Post at 9:00'); await dana.key(' sharp'); await sam.caret('# Launch plan'); await sam.key(' v2'); await sleep(300);
    await shot(dana, '4-reconnecting');
    await dana.run(`layoutFixture.bridge.cloudApi = layoutFixture.api; window.dispatchEvent(new Event('online'))`);
    await dana.live();
    await both(t => t.includes('9:00 sharp') && t.includes('Launch plan v2'), sam, dana);
    check(true, 'typing-while-away-is-kept');

    // The owner makes Dana a viewer while both have the file open.
    await api('sam', 'PUT', `/v1/shares/${cloud.id}/people`, { people: [{ email: cloud.people.dana.email, role: 'viewer' }, { email: cloud.people.ben.email, role: 'viewer' }] });
    await dana.until(`!document.querySelector('[data-library-can-edit]')`, 'lost Can edit');
    await dana.until(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Source') || !!${dana.area}`, 'reopened');
    await dana.run(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Source')?.click()`);
    await dana.until(`${dana.area}?.readOnly === true`, 'read-only');
    await dana.live();
    await sam.key('!');
    await both(t => t.includes('v2!'), sam, dana);
    await shot(dana, '5-made-a-viewer');
    check(await dana.run(`!document.querySelector('[data-library-held]')`), 'nothing-is-said-to-be-unsent');
    check(await dana.run(`${dana.area}.readOnly`), 'a-lowered-role-takes-effect-while-open');

    // Stop sharing: the owner keeps an ordinary file.
    await api('sam', 'DELETE', `/v1/shares/${cloud.id}`);
    await sam.until(`!document.querySelector('[data-live]')`, 'left the room');
    check((await sam.file()).includes('v2!'), 'the-owner-keeps-the-text');
    check(report.plain === 0, 'no-readable-text-in-any-request');
    if (windows.some(w => w.isVisible() || w.isFocused())) throw Error('Isolation invariant failed');
    if (report.offMachine.length) throw Error('Requests left the machine');
    const video = cp.spawnSync('ffmpeg', ['-y', '-framerate', '10', '-i', path.join(frames, 'a-%04d.png'), '-framerate', '10', '-i', path.join(frames, 'b-%04d.png'), '-filter_complex', 'hstack,pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(out, 'editing-together.mp4')], { encoding: 'utf8', windowsHide: true });
    report.video = video.status === 0 ? path.join(out, 'editing-together.mp4') : `ffmpeg: ${video.error ?? video.stderr.slice(-300)}`;
    report.success = true;
  } catch (e) { report.errors.push(String(e.stack || e)); report.success = false; for (const [i, w] of windows.entries()) { w.webContents.invalidate(); await sleep(200); fs.writeFileSync(path.join(out, `failed-${i}.png`), (await w.capturePage(undefined, { stayHidden: true })).toPNG()); } }
  finally {
    server.stdin.end(); server.kill();
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    for (const w of windows) w.destroy();
    app.exit(report.success ? 0 : 1);
  }
});
