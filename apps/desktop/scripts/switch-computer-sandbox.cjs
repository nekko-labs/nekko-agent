// A new chat in the real App switched to another computer from Run on: what the window does while
// the chat is made there. Synthetic bridge with the round trips of a computer on the LAN. Hidden,
// off-screen, non-focusable; renderer input only. Writes frames, a GIF and report.json.
//   NEKKO_LAYOUT_SANDBOX=switch-computer-sandbox.cjs NEKKO_TEST_LABEL=switch-after node apps/desktop/scripts/layout-evidence-integration.cjs
// Baseline: add NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=switch-before.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const before = !!process.env.NEKKO_TEST_SOURCE;
const prefix = before ? 'before-' : 'after-';
const shots = path.resolve(out, '../../../.shots/switch-computer');
fs.mkdirSync(shots, { recursive: true });
useProfile(app, out, { sessionData: true });
app.disableHardwareAcceleration();
const report = { before, checks: [], errors: [], notes: {} };
const DESK = { id: 'desk', name: 'Desktop', color: 1, icon: 'desktop', state: 'online', route: 'lan', read: true, change: true };
const CATALOG = { providers: [{ id: 'fixture', kind: 'openai', enabled: true, label: 'ChatGPT (subscription)', auth: 'subscription' }], workspaces: [] };

app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1200, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('focus', () => report.errors.push('Took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push('console: ' + String(e.message).slice(0, 300)); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const wait = async (sel) => { for (let i = 0; i < 80; i++) { if (await run(`!!document.querySelector(${JSON.stringify(sel)})`)) return; await sleep(100); } throw Error('Missing ' + sel); };
  const check = (name, value) => report.checks.push({ name, value });
  let frames = null, last = null;
  win.webContents.on('paint', (_e, _dirty, image) => { last = image; if (frames) frames.push({ at: Date.now(), image }); });
  win.webContents.setFrameRate(30);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    await run(`(()=>{
      const f = layoutFixture, b = f.bridge, lan = (ms) => new Promise((r) => setTimeout(r, ms));
      const drafts = {}; const read = b.getSession;
      b.getComposerDraft = async (id) => drafts[id] ?? { revision: '', draft: null };
      b.setComposerDraft = async (id, _r, draft) => { drafts[id] = { revision: String(Date.now()), draft }; return drafts[id]; };
      b.getSession = async (id) => { if (id.startsWith('@')) await lan(250); return read(id); };
      b.getSessionPage = (id) => b.getSession(id);
      b.importTodos = async () => ({ book: { rev: 1, todos: [], notes: [] } });
      b.createSessionOn = async (c) => { await lan(400); const s = { ...f.records.find((r) => r.id === 'd'), id: '@' + c + ':new', createdAt: Date.now(), updatedAt: Date.now() }; f.records.push(s); return s; };
      b.deleteSession = async (id) => { const i = f.records.findIndex((r) => r.id === id); if (i >= 0) f.records.splice(i, 1); return true; };
      b.listComputers = async () => [${JSON.stringify(DESK)}];
      f.store.setState({ computers: [${JSON.stringify(DESK)}], computerCatalogs: { desk: ${JSON.stringify(CATALOG)} } });
      f.store.getState().focusChatOnWall('d');
    })()`);
    await wait('[data-session-id="d"] [data-clean-start-greeting]'); await wait('[data-run-on]'); await sleep(1500);
    await run(`(()=>{ const box = document.querySelector('[data-session-id="d"] .composer'); (box.querySelector('textarea,[contenteditable]')).focus(); document.execCommand('insertText', false, 'Tidy the release notes'); })()`);
    await sleep(900);
    await run(`(()=>{ const q = (s) => document.querySelector(s); window.__was = { pane: q('[data-session-id="d"]'), greeting: q('[data-clean-start-greeting]'), words: q('[data-clean-start-greeting]').textContent, box: q('[data-session-id="d"] .composer') };
      window.__seen = { skeleton: 0, words: new Set() }; const look = () => { const g = q('[data-clean-start-greeting]'); if (g) window.__seen.words.add(g.textContent); else window.__seen.skeleton++; requestAnimationFrame(look); }; look(); })()`);
    await run(`document.querySelector('[data-run-on]').click()`);
    await wait('[data-run-on-choice="desk"]'); await sleep(500);
    frames = []; const start = Date.now();
    await run(`document.querySelector('[data-run-on-choice="desk"]').click()`);
    await sleep(150);
    report.notes.chipWhileMoving = await run(`document.querySelector('[data-run-on]')?.textContent`);
    await wait('[data-session-id^="@desk"]'); await sleep(1500);
    const taken = frames; frames = null;
    const now = await run(`(()=>{ const q = (s) => document.querySelector(s); const w = window.__was, pane = q('[data-session-id^="@desk"]'); return { samePane: pane === w.pane, sameGreeting: q('[data-clean-start-greeting]') === w.greeting, sameWords: q('[data-clean-start-greeting]')?.textContent === w.words, sameBox: pane.querySelector('.composer') === w.box, draft: pane.querySelector('.composer').textContent.includes('Tidy the release notes'), focusKept: pane.contains(document.activeElement), chip: q('[data-run-on]')?.textContent, framesWithoutGreeting: window.__seen.skeleton, greetings: [...window.__seen.words] }; })()`);
    report.notes.after = now;
    report.notes.repaints = taken.length;
    for (const k of ['samePane', 'sameGreeting', 'sameWords', 'sameBox', 'draft']) check(k, !!now[k]);
    check('greeting never left', now.framesWithoutGreeting === 0);
    // One frame each 100 ms, whatever the paints did, so both clips run at the real speed.
    const { PNG } = require('pngjs'); const { GifWriter } = require('omggif');
    const picks = []; for (let t = 0; t <= 2000; t += 100) { const f = taken.filter((x) => x.at - start <= t).at(-1) ?? taken[0]; if (f) picks.push(f.image.resize({ width: 900 })); }
    const pngs = picks.map((i) => PNG.sync.read(i.toPNG()));
    const count = new Map(); for (const p of pngs) for (let i = 0; i < p.data.length; i += 4) { const c = (p.data[i] << 16) | (p.data[i + 1] << 8) | p.data[i + 2]; count.set(c, (count.get(c) ?? 0) + 1); }
    const palette = [...count].sort((a, b) => b[1] - a[1]).slice(0, 256).map(([c]) => c); while (palette.length < 256) palette.push(0);
    const near = new Map(); const index = (c) => { let i = near.get(c); if (i !== undefined) return i; let best = Infinity; i = 0; palette.forEach((p, n) => { const d = ((p >> 16) - (c >> 16)) ** 2 + (((p >> 8) & 255) - ((c >> 8) & 255)) ** 2 + ((p & 255) - (c & 255)) ** 2; if (d < best) { best = d; i = n; } }); near.set(c, i); return i; };
    const { width, height } = pngs[0]; const buf = Buffer.alloc(width * height * pngs.length + 65536); const gif = new GifWriter(buf, width, height, { palette, loop: 0 });
    pngs.forEach((p, n) => { const px = new Uint8Array(width * height); for (let i = 0; i < px.length; i++) px[i] = index((p.data[i * 4] << 16) | (p.data[i * 4 + 1] << 8) | p.data[i * 4 + 2]); gif.addFrame(0, 0, width, height, px, { delay: n === pngs.length - 1 ? 150 : 10 }); });
    fs.writeFileSync(path.join(shots, prefix + 'switch.gif'), buf.subarray(0, gif.end()));
    const at = (t) => (taken.filter((x) => x.at - start <= t).at(-1) ?? taken[0]).image;
    for (const t of [200, 500, 600, 750]) fs.writeFileSync(path.join(shots, `${prefix}${t}ms.png`), at(t).toPNG());
    fs.writeFileSync(path.join(shots, prefix + 'end.png'), last.toPNG());
  } catch (e) { report.errors.push(String(e.stack || e)); }
  finally {
    fs.writeFileSync(path.join(shots, prefix + 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    // The base is captured to show the old behaviour, so its checks are recorded, not enforced.
    app.exit(report.errors.some((e) => !/^console:/.test(e)) || (!before && report.checks.some((c) => !c.value)) ? 1 : 0);
  }
});
