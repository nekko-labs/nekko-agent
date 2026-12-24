// Hidden, isolated full-App Settings → Storage evidence and interaction checks (#3504).
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const report = { captures: [], checks: [], errors: [], rendererErrors: [] };
const GB = 1e9, GiB = 2 ** 30;
// This Mac's sizes on 2026-11-26, at the point the disk had 14 GB free.
const fixture = {
  usage: { measuredAt: Date.now() - 120000, measuring: false, disk: { total: 2e12, free: 14 * GB }, worktreeBytes: {}, categories: [
    { id: 'worktrees', bytes: 180 * GB, detail: { count: 158, buildOutputBytes: 135 * GB } },
    { id: 'runners', bytes: 134 * GB },
    { id: 'models', bytes: 53 * GB, detail: { elsewhere: false } },
    { id: 'history', bytes: 1.2 * GB, detail: { picturesBytes: 113e6 } },
    { id: 'caches', bytes: 1.9 * GB },
    { id: 'other', bytes: 70e6 },
  ] },
  images: [
    { name: 'images/default', bytes: 55 * GB, modifiedAt: Date.UTC(2026, 10, 2), inUse: true, kind: 'macos' },
    { name: 'images/linux', bytes: 2.9 * GB, modifiedAt: Date.UTC(2026, 10, 9), inUse: true, kind: 'linux' },
    { name: 'images/linux-cache', bytes: 0.55 * GB, modifiedAt: Date.UTC(2026, 10, 9), inUse: true, kind: 'cache' },
    { name: 'old-image-tart-2026-10-29', bytes: 76 * GB, modifiedAt: Date.UTC(2026, 9, 29), inUse: false, kind: 'other' },
  ],
  outputs: { offered: [{ root: '/Users/me/code/project/.worktrees/fixture', path: 'target/debug/incremental', bytes: 2.4 * GB, token: 'disposable' }], kept: 1 },
  preview: { idle: [
    { root: '/Users/me/code/nekko-agent/.worktrees/compact-agents-panel', projectName: 'nekko-agent', branch: 'compact-agents-panel', head: 'a1b2c3d4', reviewKey: 'fixture-agents', bytes: 2.4 * GB, reason: 'pushed' },
    { root: '/Users/me/code/nekko-agent/.worktrees/p4-fleet', projectName: 'nekko-agent', branch: 'feat/p4-fleet', head: 'b2c3d4e5', reviewKey: 'fixture-fleet', bytes: 1.9 * GB, reason: 'merged' },
    { root: '/Users/me/code/nekko-agent/.worktrees/3467-compact-cloud-models', projectName: 'nekko-agent', branch: '3467-compact-cloud-models', head: 'c3d4e5f6', reviewKey: 'fixture-cloud', bytes: 1.8 * GB, reason: 'merged' },
    { root: '/Users/me/code/nekko-agent/.worktrees/claude-usage-unified-windows', projectName: 'nekko-agent', branch: 'claude-usage-unified-windows', head: 'd4e5f6a7', reviewKey: 'fixture-usage', bytes: 1.6 * GB, reason: 'pushed' },
    { root: '/Users/me/code/nekko-agent/.worktrees/merge-sweep-2518', projectName: 'nekko-agent', branch: null, head: '8c1e0a2ff', bytes: 1.2 * GB, reason: 'pushed' },
  ], kept: { recent: 14, dirty: 9, unpushed: 3, running: 1 } },
  // A Windows machine's sizes on 2026-12-20, before Docker was pruned and compacted (#5399).
  devtools: { measuredAt: Date.now() - 60000, tools: [
    { id: 'docker', bytes: 97.7 * GB, detail: { running: true, liveBytes: 12.819 * GB, diskImageBytes: 97.7 * GB, canCompact: true, compactEstimate: 84.881 * GB,
      live: { images: { bytes: 9.416 * GB, reclaimable: 9.299 * GB, count: 2 }, containers: { bytes: 0, reclaimable: 0, count: 0 }, volumes: { bytes: 3.403 * GB, reclaimable: 3.403 * GB, count: 11 }, buildCache: { bytes: 0, reclaimable: 0, count: 0 } } } },
    { id: 'uv', bytes: 7.03 * GB, path: 'C:/Users/me/AppData/Local/uv/cache', canClean: true },
    { id: 'npm', bytes: 4.28 * GB, path: 'C:/Users/me/AppData/Local/npm-cache', canClean: true },
    { id: 'pnpm', bytes: 3.28 * GB, path: 'C:/Users/me/AppData/Local/pnpm/store', canClean: true },
    { id: 'pip', bytes: 0.72 * GB, path: 'C:/Users/me/AppData/Local/pip/cache', canClean: false },
  ] },
  // #5401: what this Windows machine's chat logs named on 2026-12-20, with the Swift volumes as they were before Docker was cleared.
  agentItems: { dockerChecked: true, chatsRead: 206, measuredAt: Date.now() - 30000, items: [
    { kind: 'folder', name: 'C:\\Users\\me\\AppData\\Local\\Temp\\ios-next-up', bytes: 4.1 * GB, created: true, inUse: false, reason: null, removable: true, chats: [{ id: 's_ios', title: 'iOS next up panel', lastActive: Date.UTC(2026, 11, 3) }] },
    { kind: 'folder', name: 'C:\\Users\\me\\.bench\\polystrata\\app', bytes: 0.96 * GB, created: true, inUse: false, reason: null, removable: false, chats: [{ id: 's_bench', title: 'Polystrata benchmark', lastActive: Date.UTC(2026, 10, 21) }] },
    { kind: 'volume', name: 'nekko-swift-livecard', bytes: 0.62 * GB, created: true, inUse: false, reason: null, removable: true, chats: [{ id: 's_live', title: 'Live card on the lock screen', lastActive: Date.UTC(2026, 10, 6) }, { id: 's_gone', title: '', lastActive: Date.UTC(2026, 10, 4) }] },
    { kind: 'folder', name: 'C:\\Users\\me\\AppData\\Local\\Temp\\nekko5298', bytes: 0.43 * GB, created: false, inUse: true, reason: 'written', removable: false, chats: [{ id: 's_5298', title: 'Phone access for voice', lastActive: Date.now() - 3600e3 }] },
    { kind: 'volume', name: 'nekko-swift-login-accounts', bytes: 0.41 * GB, created: true, inUse: true, reason: 'recent-chat', removable: false, chats: [{ id: 's_login', title: 'Sign in with several accounts', lastActive: Date.now() - 2 * 86400e3 }] },
    { kind: 'image', name: 'swift:6.1-noble', bytes: 4.48 * GB, created: false, inUse: false, reason: null, removable: true, chats: [{ id: 's_live', title: 'Live card on the lock screen', lastActive: Date.UTC(2026, 10, 6) }] },
  ] },
  cloud: { signedIn: true, oauthPending: false, keysStoredIn: 'macOS Keychain', account: { email: 'you@example.com', plan: 'pro', canSync: true },
    sync: { phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, lastSyncAt: Date.now(), error: null, progress: null, chats: 212, pushed: 0, pulled: 0, skipped: {}, fingerprint: null, joinCode: null, devices: [],
      usage: { bytes: 2.8 * GiB, limit: 5 * GiB, parts: { chats: 1.6 * GiB, library: 0.9 * GiB, revisions: 0.3 * GiB, shares: 80 * 2 ** 20 } } } },
};
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1440, height: 1000, useContentSize: true, x: -5000, y: -5000, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } });
  win.setPosition(-5000, -5000);
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') { report.rendererErrors.push(e.message.slice(0, 500)); console.error(e.message.slice(0, 500)); } });
  const run = s => win.webContents.executeJavaScript(s, true);
  const shot = async name => { await run(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const check = async (name, expression) => { const ok = await run(expression); report.checks.push({ name, ok }); if (!ok) throw Error(name); };
  const button = text => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
  const top = sel => `document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'start' })`;
  try {
    // Pass synthetic inventory as document data, never interpolate it into executable source.
    await win.loadFile(path.join(out, 'index.html'), { query: { inventory: JSON.stringify(fixture) } });
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    // The low-disk notice reads the disk as the App mounts: seed it, then load again.
    await run(`localStorage.setItem('fixture.disk', JSON.stringify(JSON.parse(new URLSearchParams(location.search).get('inventory')).usage.disk))`);
    await run(`localStorage.setItem('fixture.merged', 'true'); localStorage.removeItem('nekko.storageAudit.snoozedUntil'); localStorage.removeItem('nekko.storage.agentItemsLooked')`);
    // #5402: a disk with room that lost 18 GB since yesterday, so the drop band speaks instead of the low-disk one.
    if (process.env.NEKKO_STORAGE_SUGGESTIONS) await run(`localStorage.setItem('fixture.disk', JSON.stringify({ total: 2e12, free: 150e9 })); localStorage.removeItem('nekko.diskDrop.snoozedUntil'); localStorage.setItem('nekko.disk.samples', JSON.stringify([{ at: Date.now() - 20 * 3600e3, free: 168e9 }, { at: Date.now() - 2 * 3600e3, free: 160e9 }]))`);
    await win.reload();
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(() => {
      const f = layoutFixture, d = JSON.parse(new URLSearchParams(location.search).get('inventory'));
      f.bridge.setSessionOptions = async (id, options) => Object.assign(f.records.find(s => s.id === id), options);
      f.bridge.getRemoteStatus = async () => ({ enabled: false });
      f.bridge.getStorageUsage = async () => d.usage;
      f.bridge.getDiskSpace = async () => d.usage.disk;
      f.bridge.listRunnerImages = async () => d.images;
      f.bridge.worktreeOutputs = async (request) => {
        if (request.action === 'available') return true;
        await new Promise(r => setTimeout(r, 250));
        if (request.action === 'preview') return d.outputs;
        if (request.action !== 'clean' || request.root !== d.outputs.offered[0].root || request.token !== 'disposable') throw Error('Unexpected fixture request');
        window.cleanedOutputs = (window.cleanedOutputs || 0) + 1;
        return { complete: true, freed: d.outputs.offered[0].bytes, files: 3 };
      };
      f.bridge.scanIdleWorktrees = async ({ action }) => {
        if (action === 'start') { window.scanStarts = (window.scanStarts || 0) + 1; window.scanPolls = 0; return { id: 1, total: null, checked: 0 }; }
        if (action === 'cancel') return null;
        const checked = [18, 64, 112, 148, 158][Math.min(window.scanPolls++, 4)];
        return { id: 1, total: 158, checked, preview: checked === 158 ? d.preview : null };
      };
      // One root per call, slow enough to see the progress, as on a real disk.
      f.bridge.removeWorktrees = async targets => {
        const roots = targets.map(target => typeof target === 'string' ? target : target.root);
        window.removalTargets = [...(window.removalTargets || []), ...targets];
        await new Promise(r => setTimeout(r, 600));
        window.removed = [...(window.removed || []), ...roots];
        if (roots[0].endsWith('3467-compact-cloud-models')) return { removed: [], freed: 0, failed: [{ root: roots[0], error: 'It was used in the last 3 days.' }] };
        return { removed: roots, freed: 1.7e9, failed: [] };
      };
      f.bridge.removeRunnerImage = async name => { window.removedImage = name; return { freed: 76e9 }; };
      f.bridge.clearAppCaches = async () => { window.cachesCleared = true; };
      f.bridge.cloudStatus = async () => d.cloud;
      f.bridge.getHistoryUsage = async () => ({ bytes: 1.2e9, count: 212 });
      f.bridge.listDevTools = async () => d.devtools;
      f.bridge.compactDocker = async () => { window.compacted = true; return { freed: 94.7e9 }; };
      f.bridge.pruneDocker = async kind => { window.pruned = kind; return { freed: 3.4e9 }; };
      f.bridge.cleanDevTool = async id => { window.cleaned = id; return { freed: 4.2e9 }; };
      f.bridge.listAgentItems = async () => { window.agentLooks = (window.agentLooks || 0) + 1; return { ...d.agentItems, items: [...d.agentItems.items].sort((a, b) => b.bytes - a.bytes) }; };
      f.bridge.removeAgentItem = async item => { window.removedAgentItem = item; return { freed: 4.1e9 }; };
      f.store.setState({ view: 'command' });
    })()`);
    await sleep(1200);
    if (process.env.NEKKO_STORAGE_SUGGESTIONS) {
      const label = (await run(`!!document.querySelector('[data-disk-drop]')`)) ? 'after' : 'before';
      await run(`layoutFixture.bridge.getStorageUsage = async () => ({ ...JSON.parse(new URLSearchParams(location.search).get('inventory')).usage, disk: { total: 2e12, free: 150e9 } }); true`);
      if (label === 'after') {
        await check('the band says how much the disk lost', `document.querySelector('[data-disk-drop]').textContent.includes('Your disk lost 18 GB in the last day. 150 GB is free.')`);
        await sleep(800);
        // A hidden capture window doesn't advance CSS animations; the band's fade-in would stay at its first frame.
        await run(`document.querySelector("[data-disk-drop]").getAnimations().forEach(a => a.finish()); true`);
        await shot('5402-after-window');
        await run(`${button('See suggestions')}.click()`); await sleep(1500);
        await check('opens Storage and snoozes a week', `!document.querySelector('#settings-storage').hidden && !document.querySelector('[data-disk-drop]') && Number(localStorage.getItem('nekko.diskDrop.snoozedUntil')) > Date.now() + 6 * 86400000`);
        await run(top('#settings-storage')); await sleep(300);
        await shot('5402-after-storage-desktop');
        await check('suggestions largest first, before chats are read', `[...document.querySelectorAll('[data-finding]')].map(f => f.dataset.finding).join() === 'worktree-builds,docker-compact,runner-images,caches,docker-unused,agent-look' && !window.agentLooks`);
        await run(`document.querySelector('[data-finding="agent-look"] button').click()`); await sleep(800);
        await check('looking through chats adds what agents left', `window.agentLooks === 1 && !!document.querySelector('[data-finding="agent-leftovers"]') && !document.querySelector('[data-finding="agent-look"]')`);
        await run(top('[data-storage-suggestions]')); await sleep(300);
        await shot('5402-after-suggestions-desktop');
        win.setContentSize(390, 844); await sleep(350);
        await run(top('[data-storage-suggestions]')); await sleep(150);
        await check('suggestions fit at 390', `[...document.querySelectorAll('[data-storage-suggestions], [data-storage-suggestions] *')].every(e => e.getBoundingClientRect().right <= innerWidth + 1)`);
        await shot('5402-after-narrow');
        await run(`document.documentElement.dataset.theme = 'light'`); await sleep(300);
        await shot('5402-after-narrow-light');
      } else {
        // Main has no band; its Storage page top is the #5401 run's storage-desktop shot.
        await shot('5402-before-window');
      }
      report.bounds = win.getBounds(); report.visible = win.isVisible(); report.focusable = win.isFocusable();
      if (report.visible || report.focusable || report.bounds.x >= 0) throw Error('fixture was not hidden, non-focusable and off-screen');
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ label, checks: report.checks.length, failed: report.checks.filter(c => !c.ok).map(c => c.name), errors: report.errors }));
      app.exit(0);
      return;
    }
    await check('low-disk notice shows', `document.querySelector('[data-low-disk="low"]')?.textContent.includes('Your disk is almost full: 14 GB free.')`);
    await shot('low-disk-notice');
    await check('old merged reminder visible', `!!document.querySelector('[data-merged-reminder]')`);
    await run(`document.querySelector('[data-merged-reminder] button:last-child').click()`);
    await check('not now snoozes for a week without starting a chat', `!document.querySelector('[data-merged-reminder]') && Number(localStorage.getItem('nekko.storageAudit.snoozedUntil')) > Date.now() + 6 * 86400000 && !layoutFixture.lastSend`);
    await run(`${button("See what's using it")}.click()`); await sleep(1200);
    await check('notice opens Storage', `!document.querySelector('#settings-storage').hidden && document.querySelector('[data-storage-row="worktrees"]')?.textContent.includes('180 GB')`);
    await check('rows largest first', `[...document.querySelectorAll('[data-storage-row]')].filter(r => !r.closest('[data-storage-devtools]')).map(r => r.dataset.storageRow).join() === 'worktrees,runners,models,caches,history,other'`);
    await run(top('#settings-storage')); await sleep(200);
    await shot('storage-desktop');
    // #5401: Made by agents outside Nekko, under Developer tools (before: the page went on to Nekko Cloud).
    if (process.env.NEKKO_STORAGE_AGENT_ITEMS) {
      const label = (await run(`!!document.querySelector('[data-storage-agent-items]')`)) ? 'after' : 'before';
      const section = '[data-storage-agent-items]';
      if (label === 'before') {
        await run(`(document.querySelector('[data-storage-devtools]') || document.querySelector('[data-storage-row="other"]')).scrollIntoView({ block: 'start' })`); await sleep(150);
        await shot('5401-before-desktop');
      } else {
        await run(top(section)); await sleep(150);
        await check('asks before reading chats', `!window.agentLooks && !!${button('Look through chats')}`);
        await shot('5401-after-first-visit-desktop');
        await run(`${button('Look through chats')}.click()`); await sleep(400);
        await check('lists largest first after looking', `window.agentLooks === 1 && [...document.querySelectorAll('[data-agent-item]')].map(r => r.dataset.agentItem.split(/[\\\\/]/).pop()).join() === 'swift:6.1-noble,ios-next-up,app,nekko-swift-livecard,nekko5298,nekko-swift-login-accounts'`);
        await check('a folder outside temp is only shown', `!document.querySelector('[data-agent-item$="app"] button.text-danger-text')`);
        await run(top(section)); await sleep(150);
        await shot('5401-after-list-desktop');
        await run(`document.querySelector('[data-agent-item$="ios-next-up"] button.text-danger-text').click()`); await sleep(200);
        await run(`document.querySelector('[role=alertdialog]').scrollIntoView({ block: 'center' })`); await sleep(150);
        await shot('5401-after-remove-confirm-desktop');
        await run(`${button('Remove permanently')}.click()`); await sleep(400);
        await check('removes the picked folder after confirming, then looks again', `window.removedAgentItem?.name.endsWith('ios-next-up') && window.agentLooks === 2`);
        win.setContentSize(390, 844); await sleep(350);
        await run(top(section)); await sleep(150);
        await check('the section fits at 390', `[...document.querySelectorAll('${section}, ${section} *')].every(e => e.getBoundingClientRect().right <= innerWidth + 1)`);
        await shot('5401-after-narrow');
        await run(`document.documentElement.dataset.theme = 'light'`); await sleep(300);
        await shot('5401-after-narrow-light');
      }
      report.bounds = win.getBounds(); report.visible = win.isVisible(); report.focusable = win.isFocusable();
      if (report.visible || report.focusable || report.bounds.x >= 0) throw Error('fixture was not hidden, non-focusable and off-screen');
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ label, checks: report.checks.length, failed: report.checks.filter(c => !c.ok).map(c => c.name), errors: report.errors }));
      app.exit(0);
      return;
    }
    // #5399: Developer tools under the Nekko rows (before: the page went straight on to Nekko Cloud).
    if (process.env.NEKKO_STORAGE_DEVTOOLS) {
      const label = (await run(`!!document.querySelector('[data-storage-devtools]')`)) ? 'after' : 'before';
      if (label === 'before') {
        await run(`document.querySelector('[data-storage-row="other"]').scrollIntoView({ block: 'start' })`); await sleep(150);
        await shot('5399-before-desktop');
      } else {
        await run(top('[data-storage-devtools]')); await sleep(150);
        await check('developer tools largest first, after the Nekko rows', `[...document.querySelectorAll('[data-storage-devtools] [data-storage-row]')].map(r => r.dataset.storageRow).join() === 'docker,uv,npm,pnpm,pip'`);
        await check('a tool that is not installed offers no clean', `!document.querySelector('[data-storage-row="pip"] button')`);
        await shot('5399-after-desktop');
        await run(`${button('Review…')}.click()`); await sleep(200);
        await check('empty kinds are left out', `[...document.querySelectorAll('[data-docker-part]')].map(p => p.dataset.dockerPart).join() === 'images,volumes'`);
        await run(`document.querySelector('[data-docker-part="volumes"] button').click()`); await sleep(200);
        await run(`document.querySelector('[role=alertdialog]').scrollIntoView({ block: 'center' })`); await sleep(150);
        await shot('5399-after-volumes-confirm-desktop');
        await run(`${button('Remove permanently')}.click()`); await sleep(300);
        await check('prunes only volumes, after confirming', `window.pruned === 'volumes'`);
        await run(`${button('Compact…')}.click()`); await sleep(200);
        await run(`document.querySelector('[role=alertdialog]').scrollIntoView({ block: 'center' })`); await sleep(150);
        await shot('5399-after-compact-confirm-desktop');
        await run(`${button('Compact')}.click()`); await sleep(300);
        await check('compacts after confirming', 'window.compacted === true');
        win.setContentSize(390, 844); await sleep(350);
        await run(top('[data-storage-devtools]')); await sleep(150);
        // The page as a whole already overflows at 390 on main (the header meter, the worktrees row's buttons): check this section.
        await check('developer tools fit at 390', `[...document.querySelectorAll('[data-storage-devtools], [data-storage-devtools] *')].every(e => e.getBoundingClientRect().right <= innerWidth + 1)`);
        await shot('5399-after-narrow');
        await run(`document.documentElement.dataset.theme = 'light'`); await sleep(300);
        await shot('5399-after-narrow-light');
      }
      report.bounds = win.getBounds(); report.visible = win.isVisible(); report.focusable = win.isFocusable();
      if (report.visible || report.focusable || report.bounds.x >= 0) throw Error('fixture was not hidden, non-focusable and off-screen');
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ label, checks: report.checks.length, failed: report.checks.filter(c => !c.ok).map(c => c.name), errors: report.errors }));
      app.exit(0);
      return;
    }
    if (process.env.NEKKO_STORAGE_OUTPUTS || process.env.NEKKO_STORAGE_OUTPUTS_BASELINE) {
      win.setContentSize(390, 844); await sleep(350);
      await run(top('[data-storage-row=worktrees]')); await sleep(150);
      await shot('storage-worktree-row-narrow');
      win.setContentSize(1440, 1000); await sleep(350);
      await run(top('#settings-storage')); await sleep(150);
    }
    if (process.env.NEKKO_STORAGE_OUTPUTS_BASELINE) await check('base has keyed review but no build cleanup action', `!!${button('Review idle worktrees…')} && !${button('Clean build output…')}`);
    if (process.env.NEKKO_STORAGE_OUTPUTS) {
      await check('keyed review and output cleanup appear as separate actions', `!!${button('Review idle worktrees…')} && !!${button('Clean build output…')}`);
      await run(`${button('Clean build output…')}.click()`);
      await sleep(450);
      await check('preview did not remove anything', `!!document.querySelector('[data-worktree-outputs] input') && !window.cleanedOutputs && !window.removed`);
      await run(`document.querySelector('[data-worktree-outputs] input').click()`);
      await sleep(180);
      await check('separate confirmation shows the exact estimate', `document.querySelector('[aria-label="Confirm build output cleanup"]')?.textContent.includes('2.4 GB') && !window.cleanedOutputs`);
      await shot('storage-outputs-confirm-desktop');
      await run(`${button('Cancel')}.click()`);
      await check('cancel did not clean output or remove a checkout', `!document.querySelector('[data-worktree-outputs]') && !window.cleanedOutputs && !window.removed`);
      win.setContentSize(390, 844); await sleep(350);
      await run(`${button('Clean build output…')}.click()`); await sleep(450);
      await run(`document.querySelector('[data-worktree-outputs] input').click()`); await sleep(120);
      await run(top('[data-worktree-outputs]')); await sleep(150);
      await check('narrow confirmation stays within the viewport', `document.querySelector('[aria-label="Confirm build output cleanup"]').getBoundingClientRect().right <= innerWidth`);
      await shot('storage-outputs-confirm-narrow');
      for (let frame = 0; frame < 14; frame++) {
        if (frame === 4) await run(`${button('Clean build output')}.click()`);
        const image = await win.capturePage(undefined, { stayHidden: true });
        fs.writeFileSync(path.join(out, `output-frame-${String(frame).padStart(2, '0')}.png`), image.toPNG());
        await sleep(110);
      }
      await check('confirmed output-only cleanup ends in Storage', `window.cleanedOutputs === 1 && !window.scanStarts && !window.removalTargets && !document.querySelector('#settings-storage').hidden && document.querySelector('[data-worktree-outputs]').textContent.includes('The checkout is still here.')`);
      await shot('storage-outputs-result-narrow');
      await run(`${button('Done')}.click()`);
      win.setContentSize(1440, 1000); await sleep(350);
    }

    const worktreeButton = `document.querySelector('[data-storage-row=worktrees] button')`;
    const progress = `document.querySelector('[data-idle-worktrees="checking"] [role=progressbar]')`;
    if (process.env.NEKKO_STORAGE_PROGRESS_ONLY) {
      await run(`void (layoutFixture.bridge.getStorageUsage = async () => ({ ...JSON.parse(new URLSearchParams(location.search).get('inventory')).usage, measuring: true }))`);
      await run(`document.querySelector('[data-storage-refresh]').click()`);
      await sleep(100);
    }
    const modern = await run(`${worktreeButton}.textContent.includes('Review idle')`);
    await run(`${worktreeButton}.click()`); await sleep(490);
    if (modern && !process.env.NEKKO_STORAGE_PROGRESS_ONLY) {
      await run(`layoutFixture.store.getState().setView('command')`); await sleep(250);
      await run(`layoutFixture.store.getState().setView('settings')`); await sleep(150);
      if (await run(`${worktreeButton}?.getAttribute('aria-expanded') === 'false'`)) await run(`${worktreeButton}.click()`);
      await check('reopening Storage resumes the same scan', 'window.scanStarts === 1');
    }
    await check('preview shows a real completed count', `Number(${progress}?.getAttribute('aria-valuenow')) > 0 && ${progress}?.getAttribute('aria-valuemax') === '158'`);
    await sleep(180); await shot('storage-checking-desktop');
    if (process.env.NEKKO_STORAGE_PROGRESS_ONLY) {
      const counts = new Set();
      for (let i = 0; i < 15; i++) {
        counts.add(await run(`Number(${progress}?.getAttribute('aria-valuenow')) || 0`));
        const img = await win.capturePage({ x: 0, y: 0, width: 1440, height: 780 }, { stayHidden: true });
        fs.writeFileSync(path.join(out, `storage-motion-${String(i).padStart(2, '0')}.png`), img.toPNG());
        await sleep(85);
      }
      if ([...counts].filter(Boolean).length < 2) throw Error('less than two measured progress values');
      report.progressValues = [...counts];
      if (await run(`${worktreeButton}.getAttribute('aria-expanded') === 'true'`)) await run(`${button('Cancel')}.click()`);
      win.setContentSize(390, 844); await sleep(350);
      await run(`${worktreeButton}.click()`); await sleep(490);
      await run(`${progress}.parentElement.scrollIntoView({ block: 'center' })`); await sleep(150);
      report.narrow = await run(`({ width: innerWidth, documentWidth: document.documentElement.scrollWidth, barRight: ${progress}?.getBoundingClientRect().right, checked: ${progress}?.getAttribute('aria-valuenow') })`);
      await shot('storage-checking-narrow');
      await check('narrow preview fits and shows progress', `(${progress}?.getBoundingClientRect().right ?? Infinity) <= innerWidth && Number(${progress}?.getAttribute('aria-valuenow')) > 0`);
      await run(`${button('Cancel')}.click()`);
      await check('cancelling does not remove anything', `!${progress} && !window.removed`);
      report.bounds = win.getBounds(); report.visible = win.isVisible(); report.focusable = win.isFocusable();
      if (report.visible || report.focusable || report.bounds.x >= 0) throw Error('fixture was not hidden, non-focusable and off-screen');
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
      app.exit(0);
      return;
    }
    for (let i = 0; i < 35 && await run(`!!${progress}`); i++) await sleep(100);
    await check('preview starts without selection in the durable review', modern ? `document.body.textContent.includes('0 of 5 shown selected')` : `document.body.textContent.includes('5 of 5 selected')`);
    if (!modern) await run(`${button('Deselect all')}.click()`);
    await check('empty selection cannot open removal', `${button(modern ? 'Review removal…' : 'Remove 0 worktrees')}.disabled`);
    await run(`${button(modern ? 'Select all shown' : 'Select all')}.click()`);
    await run(`document.querySelector('input[data-worktree$="claude-usage-unified-windows"]').click()`);
    const panel = modern ? '[data-idle-worktrees="review"]' : '[role=alertdialog]';
    const center = sel => `document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' })`;
    await run(center(panel)); await sleep(180);
    await shot(modern ? '4876-after-review-desktop' : '4876-before-review-desktop');
    win.setContentSize(360, 844); await sleep(250);
    await run(`${center(panel)}; document.querySelector('.settings-content').scrollTop += document.querySelector('${panel}').getBoundingClientRect().top - 285`); await sleep(180);
    await check('review fits width at 360 in Dusk', `document.querySelector('${panel}').getBoundingClientRect().right <= innerWidth`);
    await shot(modern ? '4876-after-review-narrow' : '4876-before-review-narrow');
    await run(`document.documentElement.dataset.theme = 'light'`); await sleep(250);
    await check('review fits width at 360 in Light Nekko', `document.querySelector('${panel}').getBoundingClientRect().right <= innerWidth`);
    await shot(modern ? '4876-after-review-narrow-light' : '4876-before-review-narrow-light');
    win.setContentSize(1440, 1000); await run(`document.documentElement.dataset.theme = 'dark'`); await sleep(250);
    if (modern) {
      const { PNG } = require('pngjs');
      const { GifWriter } = require('omggif');
      const frames = [];
      let clip;
      const frame = async (delay = 9) => {
        if (!clip) clip = await run(`(() => { const r = document.querySelector('${panel}').getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height + 12) }; })()`);
        const image = await win.capturePage(clip, { stayHidden: true });
        frames.push({ ...PNG.sync.read(image.toPNG()), delay });
      };
      await run(center(panel)); await sleep(180);
      await frame(45);
      // Pixel frames record checkbox-to-confirmation and back, not a live delete.
      await run(`${button('Review removal…')}.click()`);
      for (let i = 0; i < 6; i++) { await sleep(35); await frame(i === 5 ? 70 : 7); }
      await check('confirmation shows only the four selected and never starts removal', `document.querySelector('[role=alertdialog]').querySelectorAll('[data-worktree-row]').length === 4 && !window.removed`);
      await shot('4876-after-confirm-desktop');
      await run(`${button('Back to review')}.click()`);
      for (let i = 0; i < 6; i++) { await sleep(35); await frame(i === 5 ? 45 : 7); }
      const palette = new Map();
      for (const { data } of frames) for (let i = 0; i < data.length; i += 4) {
        const rgb = data[i] << 16 | data[i + 1] << 8 | data[i + 2];
        palette.set(rgb, (palette.get(rgb) || 0) + 1);
      }
      const colours = [...palette].sort((a, b) => b[1] - a[1]).slice(0, 256).map(([rgb]) => rgb);
      while (colours.length < 256) colours.push(0);
      const { width, height } = frames[0];
      const bytes = Buffer.alloc(width * height * frames.length * 2 + 1024);
      const gif = new GifWriter(bytes, width, height, { palette: colours, loop: 0 });
      const indices = new Map(colours.map((c, i) => [c, i]));
      for (const { data, delay } of frames) {
        const pixels = new Uint8Array(width * height);
        for (let j = 0; j < pixels.length; j++) {
          const i = j * 4, rgb = data[i] << 16 | data[i + 1] << 8 | data[i + 2];
          if (!indices.has(rgb)) {
            const dist = c => ((c >> 16) - data[i]) ** 2 + (((c >> 8) & 255) - data[i + 1]) ** 2 + ((c & 255) - data[i + 2]) ** 2;
            let nearest = 0;
            for (let k = 1; k < colours.length; k++) if (dist(colours[k]) < dist(colours[nearest])) nearest = k;
            indices.set(rgb, nearest);
          }
          pixels[j] = indices.get(rgb);
        }
        gif.addFrame(0, 0, width, height, pixels, { delay });
      }
      const recording = path.join(out, '4876-review-motion.gif');
      fs.writeFileSync(recording, bytes.subarray(0, gif.end()));
      report.captures.push(recording);
      await run(`${button('Review removal…')}.click()`);
    }
    await run(center('[role=alertdialog]')); await sleep(150);
    await check('nothing removed before confirming', '!window.removed');
    await run(`${button('Remove 4 worktrees')}.click()`);
    for (let i = 0; i < 50 && !(await run(`document.querySelector('[data-idle-worktrees=removing]')?.textContent.includes('Removing 2 of 4…')`)); i++) await sleep(100);
    await check('shows removal progress', `document.querySelector('[data-idle-worktrees="removing"]')?.textContent.includes('Removing 2 of 4…') && !!document.querySelector('[data-worktree-state="removed"]')`);
    await run(`document.querySelector('[data-idle-worktrees]').scrollIntoView({ block: 'center' })`); await sleep(150);
    await shot('storage-removing-worktrees');
    for (let i = 0; i < 40 && !(await run(`!!document.querySelector('[data-idle-worktrees="done"]')`)); i++) await sleep(100);
    await check('keeps the result on screen with what was kept', `document.querySelector('[data-idle-worktrees="done"]')?.textContent.includes('Removed 3 worktrees, freed 5.1 GB.') && document.querySelector('[data-idle-worktrees="done"]').textContent.includes('It was used in the last 3 days.')`);
    await run(`document.querySelector('[data-idle-worktrees]').scrollIntoView({ block: 'center' })`); await sleep(150);
    await shot('storage-removed-worktrees');
    await check('removes only the ticked four','window.removed?.length === 4 && !window.removed.some(r => r.endsWith("claude-usage-unified-windows"))');
    if (modern) await check('sends confirmed keys and a path only for the legacy row', `(() => {
      const { idle } = JSON.parse(new URLSearchParams(location.search).get('inventory')).preview;
      return window.removalTargets.every(target => {
        const row = idle.find(w => w.root === (typeof target === 'string' ? target : target.root));
        return row && (row.reviewKey ? target.expectedReviewKey === row.reviewKey : typeof target === 'string');
      });
    })()`);
    if (process.env.NEKKO_STORAGE_OUTPUTS) await check('keyed checkout review never triggers another output cleanup', 'window.cleanedOutputs === 1');
    await run(`${button('Review images…')}.click()`); await sleep(200);
    await run(`document.querySelector('[data-runner-image="old-image-tart-2026-10-29"] button').click()`); await sleep(200);
    await run(`document.querySelector('[data-runner-image="old-image-tart-2026-10-29"]').scrollIntoView({ block: 'center' })`); await sleep(150);
    await shot('storage-runner-images');
    await check('in-use images have no Remove', `!document.querySelector('[data-runner-image="images/default"] button')`);
    await run(`${button('Remove permanently')}.click()`); await sleep(300);
    await check('removes the leftover image', `window.removedImage === 'old-image-tart-2026-10-29'`);
    await run(`${button('Clear caches…')}.click()`); await sleep(200);
    await run(`document.querySelector('[role=alertdialog]').scrollIntoView({ block: 'center' })`); await sleep(150);
    await shot('storage-clear-caches');
    await run(`${button('Clear caches')}.click()`); await sleep(300);
    await check('clears caches after confirming', 'window.cachesCleared === true');
    await run(top('[data-storage-cloud]')); await sleep(150);
    await check('cloud split by kind', `document.querySelector('[data-storage-cloud]').textContent.includes('Synced chats 1.6 GB')`);
    await shot('storage-cloud');
    await run(`${button('General')}.click()`); await sleep(300);
    await run(top('#chat-history')); await sleep(150);
    await check('General points to Storage', `document.querySelector('#chat-history').textContent.includes('Chat history moved to Storage.')`);
    await shot('general-chat-history-pointer');
    win.setContentSize(390, 844); await sleep(300);
    await run(`window.dispatchEvent(new CustomEvent('nekko:settings-page', { detail: 'storage' })); true`); await sleep(300);
    await run(top('#settings-storage')); await sleep(150);
    await check('no horizontal overflow at 390', 'document.documentElement.scrollWidth <= 390');
    await shot('storage-mobile');
    await run(`document.documentElement.dataset.theme = 'light'`); await sleep(300);
    await shot('storage-mobile-light');
    await run(`document.querySelector('[data-storage-suggestions]').scrollIntoView(); ${button('Ask about these')}.click()`); await sleep(700);
    await check('Storage starts a folderless audit with no acting tools, from the suggestions', `layoutFixture.lastSend?.noTools === true && layoutFixture.lastSend.text.includes('3 protected; 1 unused') && layoutFixture.lastSend.text.includes('Suggestions Nekko found with fixed rules') && !layoutFixture.lastSend.text.includes('old-image-tart') && layoutFixture.store.getState().view === 'command'`);
    await run(`localStorage.removeItem('nekko.storageAudit.snoozedUntil')`);
    await win.reload();
    for (let i = 0; i < 100 && !(await run(`!!document.querySelector('[data-merged-reminder]') && !!window.layoutFixture`)); i++) await sleep(100);
    await run(`(() => { const f = layoutFixture, d = JSON.parse(new URLSearchParams(location.search).get('inventory')); f.bridge.getStorageUsage = async () => d.usage; f.bridge.listRunnerImages = async () => d.images; f.bridge.setSessionOptions = async (id, opts) => Object.assign(f.records.find(s => s.id === id), opts); document.querySelector('[data-merged-reminder] button').click(); })()`); await sleep(800);
    await check('reminder starts audit with merge context and does not remove anything', `layoutFixture.lastSend?.noTools === true && layoutFixture.lastSend.text.includes('at least 15 merged') && !window.removed && !window.removedImage && !window.cachesCleared`);
    report.bounds = win.getBounds(); report.visible = win.isVisible(); report.focusable = win.isFocusable();
    if (report.visible || report.focusable || report.bounds.x >= 0) throw Error('fixture was not hidden, non-focusable and off-screen');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks.length, failed: report.checks.filter(c => !c.ok).map(c => c.name), errors: report.errors }, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
