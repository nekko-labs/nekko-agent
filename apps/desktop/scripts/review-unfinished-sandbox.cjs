// Next up's unfinished work (#6352): the panel, and /unfinished from its button to the picked to-dos.
// Runs the real renderer with a stub bridge and synthetic chats, hidden and non-focusable. No network or host data.
// NEKKO_LAYOUT_SANDBOX=review-unfinished-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// (NEKKO_TEST_SOURCE=<main checkout> renders main for the "before" shots.)
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'review-unfinished-profile'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const js = v => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { source: process.env.NEKKO_TEST_SOURCE || 'worktree', captures: [], checks: {}, errors: [] };
const now = Date.now();
const step = (title, i) => ({ id: `p${i}`, title, status: 'pending', kind: 'build', createdAt: now, updatedAt: now });
const summaries = {
  a: { messageCount: 4, updatedAt: now - 3600e3, firstUserText: 'Keep the quota history after a restart', agentPlan: ['Write the migration', 'Test an upgrade from 0.9', 'Open the PR'].map(step) },
  b: { messageCount: 6, updatedAt: now - 7200e3, turnFailure: { at: now, message: 'Rate limit' }, firstUserText: 'Why does the nightly build fail?' },
  c: { messageCount: 3, updatedAt: now - 9000e3, firstUserText: 'Audit the sandbox policy', lastReplyText: 'The audit is done.', replyFollowUps: [{ kind: 'suggestion', text: 'Add a test for symlinked folders' }], prUrls: ['https://example.com/pull/12'] },
};
const reply = ['Checked 3 chats. One is already done.', '', '```choices', 'Which should I do?',
  '- [x] Finish the quota migration and open its PR (Persist quota history)',
  '- [x] Rerun the nightly build now the rate limit has reset, and fix what still fails (Diagnose failed build)',
  '- Add a test for symlinked folders (Audit sandbox policy)', '```', '', 'Looks finished: Audit sandbox policy, apart from the optional test.'].join('\n');

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:|about:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const displays = screen.getAllDisplays();
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: Math.min(...displays.map(d => d.bounds.x)) - 1700, y: Math.min(...displays.map(d => d.bounds.y)) - 1200, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = code => win.webContents.executeJavaScript(code, true);
  win.on('focus', () => report.errors.push('Window received focus'));
  win.webContents.on('render-process-gone', (_e, d) => report.errors.push(`Renderer gone: ${d.reason} ${d.exitCode}`));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const until = async (code, tries = 60) => { for (let i = 0; i < tries; i++) { if (await run(code)) return true; await wait(100); } return false; };
  const click = selector => run(`(() => { const e = document.querySelector(${js(selector)}); e?.click(); return !!e; })()`);
  const capture = async (name, selector) => {
    if (win.isVisible() || win.isFocused()) report.errors.push(`${name}: window visible or focused`);
    win.webContents.invalidate();
    await wait(500);
    const rect = selector ? await run(`(() => { const r = document.querySelector(${js(selector)})?.getBoundingClientRect(); return r ? { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) } : null; })()`) : null;
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(rect || undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const open = async (tab) => {
    await win.loadFile(path.join(out, 'index.html'));
    await run(`localStorage.setItem('fixture.summaries', ${js(JSON.stringify(summaries))}); localStorage.setItem('fixture.commandWall', ${js(JSON.stringify({ zonesIntro: true, dock: { show: false }, nextUp: { show: true, side: 'right', tab } }))})`);
    await win.loadFile(path.join(out, 'index.html'));
    await until('!!window.layoutFixture && !!document.querySelector("[data-next-up-section]")');
    await win.webContents.insertCSS('*,*::before,*::after{animation:none!important;transition:none!important}');
    await wait(900);
  };
  try {
    await open('brief');
    await capture('brief', '.next-up');
    await open('next');
    await capture('next', '.next-up');
    if (await run('!!document.querySelector("[data-review-unfinished]")')) {
      await click('[data-show-unfinished]'); await wait(400);
      await capture('next-chats', '.next-up');
      report.checks.rows = await run('document.querySelectorAll(".next-up__review [data-next-up-item]").length');
      await click('[data-review-unfinished]');
      report.checks.attached = await until(`Object.values(window.layoutFixture.store.getState().activeSkillsBySession).some(l => l.some(s => s.id === 'unfinished'))`);
      await wait(1200);
      await run(`(() => { const f = window.layoutFixture; f.reviewSkill = Object.values(f.store.getState().activeSkillsBySession).flat().find(s => s.id === 'unfinished'); return true; })()`);
      report.checks.notSentYet = await run('!window.layoutFixture.lastSend');
      await capture('attached');
      const id = await run(`Object.entries(window.layoutFixture.store.getState().activeSkillsBySession).find(([, l]) => l.some(s => s.id === 'unfinished'))[0]`);
      // Save the message and its id before answering, as the engine does: the composer clears only then.
      await run(`window.layoutFixture.bridge.sendChat = async (o) => { const f = window.layoutFixture; f.lastSend = o; const s = f.records.find(r => r.id === o.sessionId); s.clientMessageIds = [...(s.clientMessageIds ?? []), o.clientMessageId]; s.messages = [...s.messages, { id: 'u' + s.messages.length, role: 'user', content: o.text, skill: o.skill, createdAt: Date.now() }]; }; true`);
      report.checks.sendButton = await run(`(() => { const all = [...document.querySelectorAll('button')].filter(b => /^Send/.test(b.getAttribute('aria-label') || b.title || '') && !b.disabled); all.at(-1)?.click(); return all.map(b => b.getAttribute('aria-label') || b.title); })()`);
      await until('!!window.layoutFixture.lastSend', 40);
      const sent = await run('window.layoutFixture.lastSend ?? null');
      report.checks.sent = sent && { skill: sent.skill, listed: (sent.text.match(/^### .*/gm) || []), tail: sent.text.slice(sent.text.indexOf('## Unfinished chats')) };
      await run(`(() => { const f = window.layoutFixture; const s = f.records.find(r => r.id === ${js(id)}); s.messages = [{ id: 'u1', role: 'user', content: window.layoutFixture.lastSend.text, skill: window.layoutFixture.lastSend.skill, createdAt: Date.now() - 60000 }, { id: 'a1', role: 'assistant', content: ${js(reply)}, createdAt: Date.now() }]; f.putCachedSession(s); f.emitAgent({ type: 'session_meta', sessionId: s.id, session: s }); f.emitAgent({ type: 'turn_end', sessionId: s.id }); f.store.getState().openChatPane(s.id); })()`);
      report.checks.choices = await until('!!document.querySelector("[data-reply-choices=open]")');
      await wait(900);
      await capture('choices');
      report.checks.cleared = await run(`!(window.layoutFixture.store.getState().activeSkillsBySession[${js(id)}] ?? []).length`);
      await run('window.layoutFixture.lastSend = null');
      await click('[data-reply-choices-send]');
      await until('!!window.layoutFixture.lastSend', 30);
      report.checks.picks = await run('window.layoutFixture.lastSend?.text ?? null');
      // In a busy chat the command is refused, not queued with its excerpts, and stays attached.
      await run(`(() => { const f = window.layoutFixture; f.lastSend = null; f.bridge.runningSessions = async () => [${js(id)}]; f.bridge.queuePrompt = async (_id, prompt) => { f.lastQueue = prompt; return null; }; const st = f.store.getState(); st.setActiveSkills(${js(id)}, [f.reviewSkill]); return true; })()`);
      await wait(600);
      report.checks.busyButtons = await run(`(() => { const all = [...document.querySelectorAll('button')].filter(b => /^(Send$|Add to queue)/.test(b.getAttribute('aria-label') || b.title || '') && !b.disabled); all.at(-1)?.click(); return all.map(b => b.getAttribute('aria-label') || b.title); })()`);
      await wait(1200);
      report.checks.busy = await run(`({ queued: window.layoutFixture.lastQueue ?? null, sent: !!window.layoutFixture.lastSend, attached: !!window.layoutFixture.store.getState().activeSkillsBySession[${js(id)}]?.length, toasts: window.layoutFixture.store.getState().toasts.map(t => t.message ?? t.text) })`);
    }
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy(); app.exit(0);
});
