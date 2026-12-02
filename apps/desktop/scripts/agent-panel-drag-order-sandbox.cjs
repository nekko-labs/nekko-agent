// Agents panel evidence for dragging chats into order outside project grouping:
// Activity grouping, Manual sort, five Done chats (two in a chat group). A chat is
// carried down the list with synthetic drag events, a frame captured at each step
// (the drop space and its line), then dropped. Hidden, off-screen, non-focusable.
// Launch through layout-evidence-integration.cjs with
// NEKKO_LAYOUT_SANDBOX=agent-panel-drag-order-sandbox.cjs.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { captures: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map(d => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map(d => d.bounds.y));
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => { report.errors.push('took focus'); });
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const crop = { x: 0, y: 0, width: 360, height: 520 };
  // A hidden window paints on demand: the first capture after a change can show the
  // frame before it, so take one to flush, then the one that is kept.
  const shot = async (name) => { await win.capturePage(crop, { stayHidden: true, stayAwake: false }); await sleep(150); const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(crop, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f); };
  const ready = async () => { for (let i = 0; i < 50 && !(await run("!!document.querySelector('[title=\"View options: group, sort and show\"]')")); i++) await sleep(200); await sleep(900); };
  const titles = () => run("Array.from(document.querySelectorAll('[data-agent-group=\"status:done\"] [data-agent-card]')).map(c => c.querySelector('[title]')?.getAttribute('title') ?? c.textContent.slice(0, 30))");
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await run(`localStorage.setItem('nekko.agentPanelView', JSON.stringify({ groupBy: 'status', sortBy: 'manual', direction: 'desc', clusterChatGroups: true })); localStorage.removeItem('nekko.agentPanelOrder');`);
    await win.reload();
    await ready();
    await run(`(() => {
      const store = layoutFixture.store;
      const base = store.getState().sessions[0];
      const now = Date.now();
      const chat = (id, title, i, chatGroup) => ({ ...base, id, title, exchangeCount: 3, phase: undefined, archivedAt: undefined, parentSessionId: undefined, taskId: undefined, pinned: false, workspaceId: undefined, chatGroup, order: undefined, updatedAt: now - i * 60000, lastReplyAt: now - i * 60000, createdAt: now - i * 60000 });
      store.setState({ sessions: [
        chat('d1', 'Fix login redirect', 1, 'Frontend'),
        chat('d2', 'Tidy header spacing', 2, 'Frontend'),
        chat('d3', 'Review drag change', 3),
        chat('d4', 'Read release notes', 4),
        chat('d5', 'Update the changelog', 5),
      ], workspaces: [], terminals: [] });
    })()`);
    await sleep(700);
    report.before = await titles();
    await shot('1-before');
    // Carry "Review drag change" (d3) down past the next card, then to the bottom.
    await run(`(() => {
      const row = document.querySelector('[data-agent-card="chat:d3"]');
      window.__dt = new DataTransfer();
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: window.__dt }));
    })()`);
    await sleep(300);
    const over = (key, frac) => run(`(() => {
      const card = document.querySelector('[data-agent-card="chat:${key}"]');
      const group = document.querySelector('[data-agent-group="status:done"]');
      const r = card.getBoundingClientRect();
      const y = r.top + r.height * ${frac};
      for (let i = 0; i < 3; i++) group.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: y, dataTransfer: window.__dt }));
      return y;
    })()`);
    await over('d4', 0.8); await sleep(400);
    report.spaceAfterD4 = await run("document.querySelector('.card-drop-space[data-open]')?.nextElementSibling?.getAttribute('data-agent-card') ?? null");
    report.openSpaceHeight = await run("document.querySelector('.card-drop-space[data-open]')?.getBoundingClientRect().height ?? null");
    if (report.openSpaceHeight !== 12) report.errors.push('Open space is ' + report.openSpaceHeight + 'px, not 12px');
    await shot('2-carried-below-next');
    await over('d5', 0.8); await sleep(400);
    report.spaceAtEnd = await run("!!document.querySelector('.card-drop-space[data-open]') && !document.querySelector('.card-drop-space[data-open]').nextElementSibling");
    await shot('3-carried-to-end');
    await over('d1', 0.2); await sleep(400);
    report.spaceInBox = await run("!!document.querySelector('[data-chat-group-cluster] .card-drop-space[data-open]')");
    await shot('4-carried-into-group-box');
    await over('d5', 0.8); await sleep(400);
    await run(`(() => {
      const group = document.querySelector('[data-agent-group="status:done"]');
      const r = document.querySelector('[data-agent-card="chat:d5"]').getBoundingClientRect();
      group.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + r.height * 0.8, dataTransfer: window.__dt }));
      document.querySelector('[data-agent-card="chat:d3"]')?.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: window.__dt }));
    })()`);
    await sleep(700);
    report.after = await titles();
    report.savedOrder = await run("localStorage.getItem('nekko.agentPanelOrder')");
    await shot('5-after-drop');
    report.hidden = !win.isVisible();
    const moved = report.after?.at?.(-1) === 'Review drag change';
    if (!moved) report.errors.push('Dropped chat did not land at the end: ' + JSON.stringify(report.after));
    if (report.spaceAfterD4 !== 'chat:d5') report.errors.push('Space did not open below the next card: ' + report.spaceAfterD4);
    if (!report.spaceAtEnd) report.errors.push('No space at the end');
    if (!report.spaceInBox) report.errors.push('No space inside the chat-group box');
    if (!report.hidden) report.errors.push('Window became visible');
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
