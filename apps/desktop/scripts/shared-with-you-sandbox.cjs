// Library's Shared with you files (#4728): the copies kept when share links opened are listed with
// the chat's files, marked Shared with you, open read-only without Open file or Share, check Nekko
// Cloud for a newer version (one has one, one was stopped), and Remove from Library forgets one.
// Synthetic bridge and a stand-in Nekko Cloud answering sealed bytes made here; isolated profile,
// hidden, off-screen, non-focusable window; every request off this machine is cancelled and recorded.
// Launch: NEKKO_LAYOUT_SANDBOX=shared-with-you-sandbox.cjs node layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
fs.rmSync(path.join(out, 'profile'), { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
app.setPath('userData', path.join(out, 'profile'));
const js = (v) => JSON.stringify(v).replace(/[<>/]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { checks: {}, errors: [], captures: [], offMachine: [] };
const b64url = (b) => Buffer.from(b).toString('base64url');

/** Seals a file the way the app and nekkoagent.com do (shareCrypto.ts, format v1). */
function seal(name, type, text, key) {
  const header = Buffer.from(JSON.stringify({ n: name, t: type }));
  const len = Buffer.alloc(4); len.writeUInt32BE(header.length);
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([len, header, Buffer.from(text)])), c.final(), c.getAuthTag()]);
  return b64url(Buffer.concat([Buffer.from([1]), nonce, body]));
}

const NOTES = 'AAAAAAAAAAAAAAAAAAAAAA';
const PRICES = 'BBBBBBBBBBBBBBBBBBBBBB';
const keyNotes = crypto.randomBytes(32);
const keyPrices = crypto.randomBytes(32);
const root = path.join(out, 'profile', 'shared-with-you').replaceAll('\\', '/');
const notesV1 = '# Q3 planning notes\n\nFirst draft from Dana.\n';
const notesV2 = '# Q3 planning notes\n\nSecond draft from Dana: the launch moves to **September 18**.\n\n- Pricing page ready by Sept 4\n- Beta invites go out Sept 11\n';
const copies = [
  { id: NOTES, key: b64url(keyNotes), revision: 2, name: 'q3-planning-notes.md', path: `${root}/${NOTES}/q3-planning-notes.md`, savedAt: Date.now() - 3 * 86400e3 },
  { id: PRICES, key: b64url(keyPrices), revision: 1, name: 'pricing-table.csv', path: `${root}/${PRICES}/pricing-table.csv`, savedAt: Date.now() - 6 * 86400e3 },
];
const files = { [copies[0].path]: notesV1, [copies[1].path]: 'plan,monthly,yearly\nFree,0,0\nPro,20,200\nTeam,40,400\n' };
const sealedNotes = seal('q3-planning-notes.md', 'text/markdown', notesV2, keyNotes);

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => {
    const ok = /^(file:|data:|blob:|devtools:|about:)/.test(d.url);
    if (!ok) report.offMachine.push(d.url);
    done({ cancel: !ok });
  });
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1320, height: 820, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  win.on('focus', () => report.errors.push('Window took focus'));
  // A link the page opens goes nowhere: it is recorded instead.
  win.webContents.setWindowOpenHandler(({ url }) => { report.opened = url; return { action: 'deny' }; });
  const run = source => win.webContents.executeJavaScript(source);
  const check = async (source, label) => { const ok = await run(source); report.checks[label] = ok; if (!ok) throw Error(label); };
  const shot = async name => {
    for (let i = 0; i < 4; i++) {
      try {
        win.webContents.invalidate(); await sleep(300);
        const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); return;
      } catch (e) { if (i === 3) throw e; await sleep(400); }
    }
  };
  // The file pane draws Markdown in its own frame: look for text in every frame.
  const anyFrameHas = async (text) => { for (const fr of win.webContents.mainFrame.framesInSubtree) { try { if ((await fr.executeJavaScript('document.body ? document.body.innerText : ""')).includes(text)) return true; } catch { /* a frame mid-load */ } } return false; };
  const until = async (source, ms = 6000) => { for (let t = 0; t < ms && !await run(source); t += 150) await sleep(150); };
  const row = title => `[...document.querySelectorAll('[data-artifact-row]')].find(b => b.textContent.includes(${js(title)}))`;
  const buttons = `[...document.querySelectorAll('[data-artifacts-view] section button, [data-artifacts-view] section a')].map(b => b.textContent.trim())`;
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run('!!window.layoutFixture'); i++) await sleep(100);
    await sleep(500);
    await run(`(() => {
      document.querySelector('.zones-intro button[aria-label="Close"]')?.click();
      localStorage.setItem('nekko.libraryIntroSeen', '1');
      localStorage.setItem('nekko.libraryLayout', 'list');
      localStorage.removeItem('nekko.libraryCollapsed'); localStorage.removeItem('library:index:v1');
      const f = layoutFixture;
      f.records.forEach(r => { r.messages = []; f.putCachedSession(r); });
      const now = Date.now(), chat = f.records[0];
      chat.title = 'Launch plan';
      chat.messages = [
        { id: 'q', role: 'user', content: 'Write the launch plan.', createdAt: now - 4000 },
        { id: 'a', role: 'assistant', content: 'Here it is: [Launch plan](/work/shop/launch-plan.md)', createdAt: now - 3000 },
      ];
      chat.updatedAt = now; f.putCachedSession(chat);
      const files = ${js(files)};
      f.files = files;
      f.copies = ${js(copies)};
      f.saved = []; f.removed = []; f.asked = [];
      f.bridge.listComments = async () => [];
      f.bridge.listDir = async (p) => (p === '/work/shop' ? [{ name: 'launch-plan.md', path: '/work/shop/launch-plan.md', dir: false }] : []);
      f.bridge.readFile = async (p) => ({ content: files[p.replaceAll('\\\\', '/')] ?? '# Launch plan\\n\\nShip it.', truncated: false, binary: false });
      f.bridge.listSharedCopies = async () => f.copies.map(c => ({ ...c }));
      f.bridge.cloudApi = async (method, p) => {
        f.asked.push(method + ' ' + p);
        await new Promise(r => setTimeout(r, 900));
        if (p === '/v1/s/${NOTES}') return { id: '${NOTES}', revision: 3, blob: ${js(sealedNotes)}, access: 'link', role: 'viewer' };
        throw new Error('no-longer-shared');
      };
      f.bridge.saveSharedCopy = async (id, name, bytes, meta) => {
        const c = f.copies.find(x => x.id === id);
        const p = c.path.replace(/[^/]+$/, name);
        files[p] = new TextDecoder().decode(bytes);
        Object.assign(c, { name, path: p, revision: meta.revision, savedAt: Date.now() });
        f.saved.push({ id, name, revision: meta.revision, key: meta.key === c.key });
        return p;
      };
      f.bridge.removeSharedCopy = async (id) => { f.removed.push(id); f.copies = f.copies.filter(c => c.id !== id); };
      f.store.setState({ settings: { ...f.store.getState().settings, theme: 'light' } }); f.store.getState().applyTheme();
      f.store.getState().refreshSessions();
      f.store.getState().setView('artifacts');
    })()`);
    await until(`!!${row('Q3 planning notes')} && !!${row('Launch plan')}`);
    await sleep(800);
    await shot('1-library-lists-shared-with-you');
    await check(`${row('Q3 planning notes')}.textContent.includes('Shared with you') && ${row('Pricing table')}.textContent.includes('Shared with you')`, 'shared-copies-listed-as-shared-with-you');
    await check(`!${row('Launch plan')}.textContent.includes('Shared with you')`, 'a-chat-file-is-not-marked');

    // Opening one: read-only, Shared with you where the path would be, no Open file or Share, and Nekko Cloud asked for a newer version.
    await run(`${row('Q3 planning notes')}.click()`);
    await until(`!!document.querySelector('[data-library-shared-note]')`);
    await sleep(250);
    await shot('2-checking-for-a-newer-version');
    await check(`document.querySelector('[data-library-shared-note]').textContent.includes('Checking for a newer version')`, 'checks-for-a-newer-version');
    await until(`document.querySelector('[data-library-shared-note]')?.textContent.includes('Updated to the newest version')`);
    for (let t = 0; t < 6000 && !await anyFrameHas('September 18'); t += 150) await sleep(150);
    await sleep(600);
    await shot('3-updated-to-the-newest-version');
    await check(`document.querySelector('[data-library-shared-note]').textContent.includes('Updated to the newest version')`, 'says-it-was-updated');
    report.checks['shows-the-newer-version'] = await anyFrameHas('September 18') && !await anyFrameHas('First draft from Dana');
    if (!report.checks['shows-the-newer-version']) throw Error('shows-the-newer-version');
    await check(`JSON.stringify(layoutFixture.saved) === ${js(JSON.stringify([{ id: NOTES, name: 'q3-planning-notes.md', revision: 3, key: true }]))}`, 'keeps-the-newer-version-with-its-key-and-revision');
    await check(`(() => { const b = ${buttons}; return !b.includes('Open file') && !b.includes('Share') && b.includes('View on the web') && b.includes('Remove from Library'); })()`, 'no-open-file-or-share-only-web-and-remove');
    await check(`document.querySelector('[data-library-view-web]').getAttribute('href') === ${js(`https://nekkoagent.com/s/${NOTES}#k=${b64url(keyNotes)}`)}`, 'view-on-the-web-is-the-share-link');
    await check(`!document.querySelector('[data-artifacts-view] section [contenteditable="true"], [data-artifacts-view] section textarea:not([readonly])')`, 'opens-read-only');

    // A stopped share keeps the last copy and says so.
    await run(`${row('Pricing table')}.click()`);
    await until(`document.querySelector('[data-library-shared-note]')?.textContent.includes('No longer shared')`);
    await sleep(500);
    await shot('4-no-longer-shared');
    await check(`document.querySelector('[data-library-shared-note]').textContent.includes('No longer shared. This is the last version you opened')`, 'stopped-share-keeps-the-copy');

    // Remove from Library forgets the copy; the list no longer has it.
    await run(`document.querySelector('[data-library-remove-shared]').click()`);
    await until(`!${row('Pricing table')}`);
    await sleep(500);
    await shot('5-removed');
    await check(`JSON.stringify(layoutFixture.removed) === ${js(JSON.stringify([PRICES]))} && !${row('Pricing table')} && !!${row('Q3 planning notes')}`, 'remove-forgets-only-that-copy');
    await check(`layoutFixture.asked.every(a => a.startsWith('GET /v1/s/') || a.endsWith('/viewers'))`, 'only-reads-shares');

    report.hidden = !win.isVisible(); report.focused = win.isFocused();
    if (!report.hidden || report.focused) throw Error('Isolation invariant failed');
    if (report.offMachine.length) throw Error('Requests left the machine');
    report.success = true;
  } catch (e) { report.errors.push(String(e.stack || e)); report.success = false; }
  finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ success: report.success, checks: report.checks, errors: report.errors.slice(0, 5) }, null, 2));
    win.destroy(); app.exit(report.success ? 0 : 1);
  }
});
