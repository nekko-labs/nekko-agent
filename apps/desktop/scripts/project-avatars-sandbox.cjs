// Project avatars and profile marks on agent rows
// (spec/agents/project-avatars-on-agent-rows.md): the agent list with three
// projects (one with an icon in its repo, two without), chats in three
// profiles, and the avatar's hover card. Hidden, off-screen, non-focusable;
// synthetic data, nothing fetched. Launch through layout-evidence-integration.cjs
// with NEKKO_LAYOUT_SANDBOX=project-avatars-sandbox.cjs. On a revision without
// avatars it captures the list only (the before shot).
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const nested = process.env.NEKKO_NESTED_PROJECT_EVIDENCE;
const nestedIcon = nested ? fs.readFileSync(path.join(__dirname, '../../../.github/icon.svg')).toString('base64') : '';
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], checks: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const win = new BrowserWindow({ width: 1024, height: 620, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name, rect) => { const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(rect, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f); };
  const check = async (name, expr) => { if (!(await run(expr))) throw Error('check failed: ' + name); report.checks.push(name); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 50 && !(await run('!!window.layoutFixture')); i++) await sleep(200);
    await sleep(600);
    await run(`(async () => {
      const f = window.layoutFixture;
      // An icon "in the repo" of one project, drawn here so nothing is fetched.
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#2f6f5e"/><path d="M8 22 L16 8 L24 22 Z" fill="#f4e7c5"/></svg>';
      f.bridge.getWorkspaceIcon = async (id) => id === 'w_getsu' ? { dataUrl: 'data:image/svg+xml;base64,' + btoa(svg), file: 'public/favicon.svg' } : null;
      const nekko = { dataUrl: 'data:image/svg+xml;base64,${nestedIcon}', file: '.github/icon.svg' };
      // A monorepo whose icon lives in an app, guessed from the chat's title.
      const hg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#3b3f8f"/><path d="M9 8v16M23 8v16M9 16h14" stroke="#fff" stroke-width="3"/></svg>';
      f.bridge.getChatProject = async (id) => id === 'repo' ? { name: 'nekko-agent', workspaceId: null, icon: nekko }
        : id === 'titled' ? { name: 'hypergate', workspaceId: null, icon: { dataUrl: 'data:image/svg+xml;base64,' + btoa(hg), file: 'apps/web/public/favicon.svg' }, fromTitle: true } : null;
      const workspaces = [
        { id: 'w_code', name: 'code', path: '/code', addedAt: 4 },
        { id: 'w_getsu', name: 'getsu', path: '/code/getsu', addedAt: 1, repo: { provider: 'github', fullName: 'nekko-labs/getsu' } },
        { id: 'w_kallarity', name: 'kallarity', path: '/code/kallarity', addedAt: 2 },
        { id: 'w_findadoc', name: 'findadoc-web', path: '/code/findadoc-web', addedAt: 3 },
      ];
      const profiles = [
        { id: 'p_personal', name: 'Personal', color: 0, icon: { kind: 'cat', id: 'lucide' }, createdAt: 1 },
        { id: 'p_work', name: 'Work', color: 3, icon: { kind: 'cat', id: 'griddy-icons-filled' }, createdAt: 2 },
        { id: 'p_client', name: 'Opkalla', color: 5, icon: { kind: 'cat', id: 'lucide' }, createdAt: 3 },
      ];
      Object.assign(f.settings, { workspaces, experimental: { ...f.settings.experimental, profiles: true }, profiles, activeProfileId: 'p_personal', machineIcon: 'laptop' });
      const t = Date.now();
      const chat = (id, title, ws, profileId, extra = {}) => ({ id, title, createdAt: t, updatedAt: t - 600e3, providerId: 'fixture', modelId: 'gpt-fixture', mode: 'agent', chatType: 'multimodal', workspaceId: ws, profileId, messages: [{ id: id + 'u', role: 'user', content: title, createdAt: t - 900e3 }, { id: id + 'a', role: 'assistant', content: 'Done.', createdAt: t - 600e3 }], attachments: [], queuedPrompts: [], ...extra });
      f.records.splice(0, f.records.length,
        chat('a', 'Persist quota history', 'w_getsu', 'p_personal'),
        chat('b', 'Diagnose failed build', 'w_kallarity', 'p_work'),
        chat('c', 'Audit sandbox policy', undefined, 'p_client', { sandboxRepos: [{ provider: 'github', fullName: 'nekko-labs/getsu', cloneUrl: '', webUrl: '' }] }),
        chat('d', 'Fix the doctor search filters', 'w_findadoc', 'p_work'),
        ...(${!!nested} ? [chat('repo', 'Fix chat repo detection', 'w_code', 'p_work'), chat('folder', 'Organize code folders', 'w_code', 'p_personal'),
          chat('titled', 'hypergate add n8n to the catalog', 'w_code', 'p_work'),
          // Another computer's chat: only what it kept travels with it.
          chat('synced', 'nekko agent compact plan modes', 'w_elsewhere', 'p_personal', { home: { deviceId: 'd2', device: 'gomi' }, chatProject: { name: 'nekko-agent', workspaceId: 'w_elsewhere', icon: nekko } })].map((r, i) => ({ ...r, updatedAt: t + i })) : []),
      );
      f.records.forEach(f.putCachedSession);
      const sum = (r) => ({ ...r, messages: undefined, messageCount: 2, exchangeCount: 2, transcriptTokens: 0, stalled: false, recentTurns: [], prUrls: [], imageCount: 0, lastReplyAt: r.updatedAt });
      f.store.setState({ settings: { ...f.settings }, sessions: f.records.map(sum), running: new Set() });
      await f.showSubagentPanel();
    })()`);
    for (let i = 0; i < 30 && !(await run("document.querySelectorAll('.agent-chip-chat').length >= 4")); i++) await sleep(200);
    await sleep(900);
    report.layout = await run("[...document.querySelectorAll('.agent-chip-chat')].map(c => { const r = c.getBoundingClientRect(); let e = c, hidden = []; while (e) { const st = getComputedStyle(e); if (st.visibility === 'hidden' || st.opacity === '0' || st.display === 'none' || (st.gridTemplateRows||'').startsWith('0')) hidden.push((e.className||e.tagName).toString().slice(0,60) + ' ' + st.visibility + ' ' + st.opacity); e = e.parentElement; } return { x: r.x, y: r.y, w: r.width, h: r.height, hidden }; })");
    report.groups = await run("[...document.querySelectorAll('[data-group-cards]')].map(g => ({ collapsed: g.dataset.collapsed, html: g.previousElementSibling?.textContent?.slice(0,60) }))");
    const rect = { x: 0, y: 0, width: 420, height: 620 };
    for (const theme of ['dark', 'light']) {
      await run(`document.documentElement.dataset.theme = '${theme}'`);
      await sleep(400);
      await shot(`agent-rows-${theme}`, rect);
    }
    await run("document.documentElement.dataset.theme = 'dark'");
    if (nested) {
      const row = (title) => `[...document.querySelectorAll('.agent-chip-chat')].find(c => c.title === '${title}')`;
      const repo = row('Fix chat repo detection');
      await check('the chat with no repo evidence keeps its folder badge', `!!${row('Organize code folders')}?.querySelector('[aria-label="Project: code"]')`);
      await check('the working chat badge matches the expected revision', nested === 'before'
        ? `!!${repo}?.querySelector('[aria-label="Project: code"]')`
        : `!!${repo}?.querySelector('[aria-label="Project: nekko-agent"] img[data-project-icon=".github/icon.svg"]')`);
      await run(`${repo}.querySelector('[data-project-avatar]').click()`);
      await sleep(500);
      await check('the tip names the project', `document.querySelector('[data-project-tip]').textContent.includes('${nested === 'before' ? 'code' : 'nekko-agent'}')`);
      if (nested !== 'before') await check('the unsaved repo does not offer to start a chat in the parent folder', "!document.querySelector('[data-project-icon-prompt]')");
      if (nested !== 'before') {
        await run(`${repo}.querySelector('[data-project-avatar]').click()`); await sleep(300);
        await check('a title naming a monorepo shows its app icon', `!!${row('hypergate add n8n to the catalog')}?.querySelector('img[data-project-icon="apps/web/public/favicon.svg"]')`);
        await check('a synced chat shows the icon it kept', `!!${row('nekko agent compact plan modes')}?.querySelector('[aria-label="Project: nekko-agent"] img[data-project-icon=".github/icon.svg"]')`);
        await shot('after-rows', { x: 0, y: 0, width: 420, height: 620 });
        await run(`${row('hypergate add n8n to the catalog')}.querySelector('[data-project-avatar]').click()`); await sleep(500);
        await check('the tip says the title named it', "document.querySelector('[data-project-tip]').textContent.includes('title names')");
        await shot('after-title-tip', { x: 0, y: 0, width: 720, height: 420 });
        throw 'done';
      }
      await shot(`${nested}-repo-tooltip`, { x: 0, y: 0, width: 720, height: 420 });
      throw 'done';
    }
    const has = await run("!!document.querySelector('[data-project-avatar]')");
    if (!has) { report.checks.push('this revision has no project avatars (before)'); throw 'done'; }
    await check('the getsu row shows the repo icon', "!!document.querySelector('[data-project-avatar=w_getsu] [data-project-icon=\"public/favicon.svg\"]')");
    await check('a project with no icon gets a pattern', "!!document.querySelector('[data-project-avatar=w_kallarity] [data-project-pattern]')");
    await check('the sandbox chat is placed in getsu by its repo', "[...document.querySelectorAll('.agent-chip-chat')].some(c => c.title === 'Audit sandbox policy' && c.querySelector('[data-project-avatar=w_getsu]'))");
    await check('profile mark leads line 2', "[...document.querySelectorAll('.agent-chip-chat')].every(c => { const l = c.children[c.querySelector('.agent-chip-zone') ? 2 : 1]; return l && l.firstElementChild?.hasAttribute('data-profile-mark'); })");
    for (const [id, name] of [['w_kallarity', 'tip-no-icon'], ['w_getsu', 'tip-icon']]) {
      await run(`document.querySelector('[data-project-avatar=${id}]').click()`);
      await sleep(500);
      await check(`${name} opens`, "!!document.querySelector('[data-project-tip]')");
      await shot(`${name}-dark`, { x: 0, y: 0, width: 720, height: 420 });
      await run(`document.querySelector('[data-project-avatar=${id}]').click()`);
      await sleep(300);
    }
    // The button starts a chat in the project with the prompt in its composer.
    await run("document.querySelector('[data-project-avatar=w_kallarity]').click()"); await sleep(400);
    await run("window.layoutFixture.store.setState({ newChat: async (ws) => { window.layoutFixture.newChatIn = ws; window.layoutFixture.store.setState({ activeSessionId: 'n9' }); } })");
    await run("document.querySelector('[data-project-icon-prompt]').click()"); await sleep(400);
    await check('the prompt goes to a new chat in kallarity', "window.layoutFixture.newChatIn === 'w_kallarity' && window.layoutFixture.store.getState().composerInbox?.sessionId === 'n9' && window.layoutFixture.store.getState().composerInbox.text.includes('kallarity') && window.layoutFixture.store.getState().composerInbox.run === false");
  } catch (e) { if (e !== 'done') { report.failed = true; report.errors.push(String((e && e.stack) || e)); } }
  report.window = { visible: win.isVisible(), focused: win.isFocused() };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks, errors: report.errors, failed: report.failed, window: report.window }, null, 2));
  app.exit(report.captures.length && !report.failed ? 0 : 1);
});
