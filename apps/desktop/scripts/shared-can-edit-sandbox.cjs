// Can edit on a file someone shared (#4678): an editor types in Library, the edit is sealed and sent,
// both changing the same lines asks which stays, losing Can edit keeps the edit here; then the owner's
// file takes an editor's version, with Undo. A stand-in Nekko Cloud in the page holds only sealed
// bytes; isolated profile, hidden, off-screen, non-focusable window; nothing leaves this machine.
// Launch: NEKKO_LAYOUT_SANDBOX=shared-can-edit-sandbox.cjs node layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { checks: {}, errors: [], captures: [], offMachine: [] };
const b64url = (b) => Buffer.from(b).toString('base64url');
function seal(name, type, text, key) {
  const header = Buffer.from(JSON.stringify({ n: name, t: type }));
  const len = Buffer.alloc(4); len.writeUInt32BE(header.length);
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
  return b64url(Buffer.concat([Buffer.from([1]), nonce, c.update(Buffer.concat([len, header, Buffer.from(text)])), c.final(), c.getAuthTag()]));
}
const THEIRS = 'AAAAAAAAAAAAAAAAAAAAAA', MINE = 'BBBBBBBBBBBBBBBBBBBBBB';
const key = crypto.randomBytes(32), ownKey = crypto.randomBytes(32);
const v1 = '# Q3 planning notes\n\nFrom Dana.\n\n- Pricing page ready by Sept 4\n- Beta invites go out Sept 11\n- Launch on September 18\n';
const copyPath = `/data/shared-with-you/${THEIRS}/q3-planning-notes.md`;
const ownPath = '/work/shop/launch-plan.md';
const plan = '# Launch plan\n\n- Write the announcement\n- Record the demo\n';
const sealedAs = {
  v1: seal('q3-planning-notes.md', 'text/markdown', v1, key),
  dana: seal('q3-planning-notes.md', 'text/markdown', v1.replace('Sept 11', 'Sept 14'), key),
  plan: seal('launch-plan.md', 'text/markdown', plan, ownKey),
  planEdited: seal('launch-plan.md', 'text/markdown', plan + '- Ask Ana for quotes\n', ownKey),
};
const digest = (t) => b64url(crypto.createHash('sha256').update(t).digest());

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
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const run = source => win.webContents.executeJavaScript(source);
  const check = async (source, label) => { const ok = await run(source); report.checks[label] = ok; if (!ok) throw Error(label); };
  const shot = async name => { win.webContents.invalidate(); await sleep(400); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const until = async (source, ms = 8000) => { for (let t = 0; t < ms && !await run(source); t += 100) await sleep(100); };
  const row = title => `[...document.querySelectorAll('[data-artifact-row]')].find(b => b.textContent.includes(${js(title)}))`;
  const note = `(document.querySelector('[data-library-shared-note]')?.textContent ?? '')`;
  const area = `document.querySelector('[data-artifacts-view] section textarea')`;
  const type = (from, to) => run(`(() => { const t = ${area}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, t.value.replace(${js(from)}, ${js(to)})); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const save = () => run(`${area}.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))`);
  const press = label => run(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${js(label)}).click()`);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run('!!window.layoutFixture'); i++) await sleep(100);
    await sleep(500);
    // Entrances hold their first frame in a hidden window.
    await win.webContents.insertCSS('.toast-item{animation:none!important;opacity:1!important;transform:none!important}');
    await run(`(() => {
      document.querySelector('.zones-intro button[aria-label="Close"]')?.click();
      localStorage.setItem('nekko.libraryIntroSeen', '1'); localStorage.setItem('nekko.libraryLayout', 'list');
      localStorage.removeItem('nekko.libraryCollapsed'); localStorage.removeItem('library:index:v1');
      localStorage.setItem('nekko.shares.v1', ${js(JSON.stringify({ [ownPath]: { id: MINE, key: b64url(ownKey), revision: 1, digest: digest(plan), updatedAt: new Date().toISOString() } }))});
      const f = layoutFixture, chat = f.records[0], now = Date.now();
      f.records.forEach(r => { r.messages = []; f.putCachedSession(r); });
      chat.title = 'Launch plan';
      chat.messages = [{ id: 'q', role: 'user', content: 'Write the launch plan.', createdAt: now - 4000 }, { id: 'a', role: 'assistant', content: 'Here it is: [Launch plan](${ownPath})', createdAt: now - 3000 }];
      chat.updatedAt = now; f.putCachedSession(chat);
      f.files = { ${js(copyPath)}: ${js(v1)}, ${js(ownPath)}: ${js(plan)} };
      f.copy = { id: '${THEIRS}', key: '${b64url(key)}', revision: 1, role: 'editor', sent: '${digest(v1)}', name: 'q3-planning-notes.md', path: ${js(copyPath)}, savedAt: now - 86400e3 };
      f.shares = { '${THEIRS}': [${js(sealedAs.v1)}], '${MINE}': [${js(sealedAs.plan)}] };
      f.role = 'editor'; f.leaks = false;
      f.bridge.listComments = async () => [];
      f.bridge.listDir = async (p) => (p === '/work/shop' ? [{ name: 'launch-plan.md', path: ${js(ownPath)}, dir: false }] : []);
      f.bridge.readFile = async (p) => ({ content: f.files[p.replaceAll('\\\\', '/')] ?? '', truncated: false, binary: false });
      f.bridge.writeFile = async (p, t) => { f.files[p.replaceAll('\\\\', '/')] = t; };
      f.bridge.listSharedCopies = async () => [{ ...f.copy }];
      f.bridge.saveSharedCopy = async (id, name, bytes, meta) => { f.files[f.copy.path] = new TextDecoder().decode(bytes); Object.assign(f.copy, meta, { name, savedAt: Date.now() }); return f.copy.path; };
      f.bridge.cloudApi = async (method, p, body) => {
        if (/planning|Pricing|announcement/.test(JSON.stringify(body ?? {}))) f.leaks = true;
        await new Promise(r => setTimeout(r, 500));
        if (p === '/v1/shares') return { shares: [{ id: '${MINE}', revision: f.shares['${MINE}'].length }] };
        const id = p.split('/')[3], list = f.shares[id];
        if (!list) throw new Error('not-found');
        const mayEdit = id === '${MINE}' || f.role === 'editor';
        if (p.endsWith('/viewers')) return { viewers: [] };
        if (p.startsWith('/v1/s/')) return { id, revision: list.length, blob: list.at(-1), access: 'people', role: mayEdit ? 'editor' : 'viewer' };
        if (!mayEdit) throw new Error('not-found');
        if (method === 'PUT') { if (body.revision !== list.length) throw new Error('conflict'); return { id, revision: list.push(body.blob) }; }
        if (p.endsWith('/versions')) return { current: { revision: list.length } };
        const n = Number(p.split('/versions/')[1]);
        if (n) return { revision: n, blob: list[n - 1] };
        return { id, revision: list.length, deletedAt: null };
      };
      f.store.setState({ settings: { ...f.store.getState().settings, theme: 'light' } }); f.store.getState().applyTheme();
      f.store.getState().refreshSessions(); f.store.getState().setView('artifacts');
    })()`);
    await until(`!!${row('Q3 planning notes')} && !!${row('Launch plan')}`);
    // The Share panel's roles, on the owner's file. NEKKO_ROLES_ONLY=1 stops here, for the shot from before Can edit.
    await run(`(() => {
      const f = layoutFixture, was = f.bridge.cloudApi;
      f.people = [{ email: 'ana@acme.example', name: 'Ana Ito', role: 'viewer', openedAt: null }, { email: 'andre@acme.example', name: 'Andre Silva', role: 'viewer', openedAt: null }]; f.linkRole = 'viewer';
      f.bridge.cloudStatus = async () => ({ signedIn: true, account: { email: 'sam@acme.example', plan: 'pro', canSync: true, features: { libraryCloud: true } } });
      f.bridge.cloudApi = async (method, p, body) => {
        if (p.startsWith('/v1/shares/suggest')) return { people: [], orgs: [{ id: 'org-1', name: 'Acme' }] };
        if (p.endsWith('/people')) f.people = f.people.map(x => ({ ...x, ...body.people.find(y => y.email === x.email) }));
        if (p.endsWith('/access')) f.linkRole = body.linkRole;
        if (p.endsWith('/people') || p.endsWith('/access') || (method === 'GET' && p === '/v1/shares/${MINE}')) return { id: '${MINE}', revision: f.shares['${MINE}'].length, deletedAt: null, access: 'link', linkRole: f.linkRole, org: null, people: f.people };
        return was(method, p, body);
      };
    })()`);
    await run(`${row('Launch plan')}.click()`);
    await until(`!!document.querySelector('[data-share-open]')`); await sleep(400);
    await run(`document.querySelector('[data-share-open]').click()`);
    await until(`!!document.querySelector('[data-share-person]')`);
    const pick = (selector, value) => run(`(() => { const s = document.querySelector(${js(selector)}); s.value = ${js(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    if (process.env.NEKKO_ROLES_ONLY) { await sleep(600); await shot('0-share-panel'); report.success = true; return; }
    await pick('[data-share-person="ana@acme.example"] select', 'editor');
    await until(`layoutFixture.people[0].role === 'editor'`); await sleep(300);
    await pick('[data-share-link-role]', 'editor');
    await until(`layoutFixture.linkRole === 'editor'`); await sleep(600);
    await shot('0-share-panel');
    await check(`document.querySelector('[data-share-person="ana@acme.example"] select').value === 'editor' && document.querySelector('[data-share-person="andre@acme.example"] select').value === 'viewer'`, 'the-owner-gives-can-edit');
    await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await sleep(300);
    await run(`document.querySelector('[data-share-panel]') && document.querySelector('[data-share-open]').click()`); await sleep(300);

    await run(`${row('Q3 planning notes')}.click()`);
    await until(`${note}.includes('Up to date')`);
    await check(`!!document.querySelector('[data-library-can-edit]')`, 'says-can-edit');
    await press('Source');
    await until(`!!${area}`);
    await check(`!${area}.readOnly`, 'opens-for-editing');
    await sleep(400);
    await shot('1-can-edit');
    await type('Sept 4', 'Sept 2'); await save();
    await until(`${note}.includes('Sending')`);
    await until(`${note}.includes('Saved. Everyone with access sees it')`);
    await shot('2-saved');
    await check(`layoutFixture.shares['${THEIRS}'].length === 2 && !layoutFixture.leaks`, 'sent-one-sealed-version');

    // Dana saves other lines first: both edits stay, under what is typed here.
    await run(`layoutFixture.shares['${THEIRS}'].push(${js(sealedAs.dana)})`);
    await type('Launch on September 18', 'Launch on September 18, at noon'); await save();
    await until(`${note}.includes('Not sent') || ${note}.includes('Saved')`);
    // Dana's copy still had Sept 4, so that line is hers and the rest is ours: one conflict, nothing sent.
    await check(`${area}.value.includes('at noon')`, 'keeps-what-was-typed');
    await run(`layoutFixture.shares['${THEIRS}'].push(${js(seal('q3-planning-notes.md', 'text/markdown', v1.replace('September 18', 'September 25'), key))})`);
    await type('at noon', 'at 9:00'); await save();
    await until(`!!document.querySelector('[data-library-keep-mine]')`);
    await shot('3-both-changed-the-same-lines');
    await check(`document.querySelector('[data-library-held]').textContent.includes('not sent yet') && !!document.querySelector('[data-library-use-theirs]')`, 'asks-which-stays');
    await run(`document.querySelector('[data-library-use-theirs]').click()`);
    await until(`${area}.value.includes('September 25')`);
    await sleep(300);
    await shot('4-took-theirs-with-undo');
    await check(`${area}.value.includes('September 25') && document.body.textContent.includes('Undo')`, 'use-theirs-offers-undo');

    // Can edit is taken away while typing.
    await run(`layoutFixture.role = 'viewer'`);
    await type('September 25', 'September 30'); await save();
    await until(`document.querySelector('[data-library-held]')?.textContent.includes('no longer edit')`);
    await sleep(500);
    await shot('5-can-edit-taken-away');
    await check(`layoutFixture.files[${js(copyPath)}].includes('September 30') && !document.querySelector('[data-library-can-edit]')`, 'the-edit-stays-here');

    // The owner's side: an editor's version comes back to the file while it is open.
    await run(`${row('Launch plan')}.click()`);
    await until(`!${note}`); await sleep(500);
    await check(`!document.querySelector('[data-library-held]')`, 'another-file-does-not-carry-the-note');
    await press('Source'); await until(`!!${area} && ${area}.value.includes('announcement')`);
    // The fixture has no to-do list, which the app reports as an error toast.
    await run(`layoutFixture.store.setState({ toasts: [] })`);
    await run(`layoutFixture.shares['${MINE}'].push(${js(sealedAs.planEdited)}); window.dispatchEvent(new Event('focus'))`);
    await until(`${area}.value.includes('Ask Ana')`);
    await sleep(400);
    await shot('6-owner-gets-the-edit');
    await check(`layoutFixture.files[${js(ownPath)}].includes('Ask Ana') && document.body.textContent.includes('has an edit from someone you shared it with')`, 'the-owners-file-takes-it');
    await run(`[...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Undo').at(-1).click()`);
    await until(`!${area}.value.includes('Ask Ana')`);
    await until(`layoutFixture.shares['${MINE}'].length === 3`);
    await check(`!layoutFixture.files[${js(ownPath)}].includes('Ask Ana') && layoutFixture.shares['${MINE}'].length === 3`, 'undo-takes-it-back-out');
    win.setContentSize(390, 820); await sleep(500);
    await run(`document.querySelector('[data-library-back]').click()`); await sleep(300);
    await run(`layoutFixture.role = 'editor'; ${row('Q3 planning notes')}.click()`); await sleep(1500);
    await shot('7-narrow');
    await check(`!!document.querySelector('[data-library-held]')`, 'an-unsent-edit-still-says-so-when-opened-again');
    await check(`!layoutFixture.leaks`, 'no-plain-text-in-any-request');
    if (win.isVisible() || win.isFocused()) throw Error('Isolation invariant failed');
    if (report.offMachine.length) throw Error('Requests left the machine');
    report.success = true;
  } catch (e) { report.errors.push(String(e.stack || e)); report.note = await run(note).catch(() => null); await shot('failed').catch(() => {}); report.success = false; }
  finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    win.destroy(); app.exit(report.success ? 0 : 1);
  }
});
