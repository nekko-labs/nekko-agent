// Synthetic renderer only: hidden (never shown), non-focusable, offscreen, no host access.
// Evidence for the composer's tucked foot row: the bottom row (Run on, folder, Mode,
// model, context) sits in a drawer that slides out from under the card, instead of
// sharing the card with the + / Send bar.
// Run: NEKKO_LAYOUT_SANDBOX=composer-drawer-sandbox.cjs NEKKO_TEST_LABEL=<label> node layout-evidence-integration.cjs
// Set NEKKO_DRAWER_BASELINE=1 on the base revision: captures only, no checks enforced.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
app.commandLine.appendSwitch('force-device-scale-factor', '2');
useProfile(app, out);
const baseline = process.env.NEKKO_DRAWER_BASELINE === '1';
const report = { assertions: [], captures: [], metrics: {}, errors: [] };
const js = value => JSON.stringify(value).replaceAll('<', '\\u003c');
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1000, height: 800, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const check = (name, pass, facts) => { report.assertions.push({ name, pass, facts }); if (!baseline && !pass) throw Error(name + ' ' + JSON.stringify(facts)); };
  // Crop to the composer section with some air around it.
  const shot = async name => {
    const r = await run(`(() => { const s = document.querySelector('.composer-section'); if (!s) return null; const b = s.getBoundingClientRect(); return { x: Math.max(0, Math.floor(b.left) - 16), y: Math.max(0, Math.floor(b.top) - 24), width: Math.min(innerWidth, Math.ceil(b.width) + 32), height: Math.ceil(b.height) + 40 }; })()`);
    const img = await win.capturePage(r ? { x: r.x, y: r.y, width: Math.min(r.width, 1000 - r.x), height: Math.min(r.height, 800 - r.y) } : undefined, { stayHidden: true });
    const f = path.join(out, name + '.png'); fs.writeFileSync(f, img.toPNG()); report.captures.push(f);
  };
  const theme = t => run(`document.documentElement.setAttribute('data-theme', ${js(t)})`);
  const geometry = () => run(`(() => {
    const card = document.querySelector('.composer');
    const bar = card?.querySelector('.composer-bar');
    const row = document.querySelector('[data-composer-mode-row]');
    const r = e => { const b = e?.getBoundingClientRect(); return b && { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) }; };
    const cs = card && getComputedStyle(card);
    const rs = row && getComputedStyle(row.closest('[data-composer-drawer]') || row);
    return { card: r(card), bar: r(bar), row: r(row), drawer: r(document.querySelector('[data-composer-drawer]')),
      rowInsideCard: !!(card && row && card.contains(row)),
      cardStyle: cs && { radius: cs.borderRadius, border: cs.border, bg: cs.backgroundColor, shadow: cs.boxShadow },
      rowStyle: rs && { bg: rs.backgroundColor, radius: rs.borderRadius, shadow: rs.boxShadow },
      overflow: document.documentElement.scrollWidth > innerWidth };
  })()`);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 60 && !await run('!!window.layoutFixture'); i++) await sleep(100);
    // The rules that style the card, so the drawer can match its edges.
    await run(`layoutFixture.showFolderComposer(false, true, 'full')`); await sleep(700);
    const dbg = win.webContents.debugger; dbg.attach('1.3');
    await dbg.sendCommand('DOM.enable'); await dbg.sendCommand('CSS.enable');
    const { root } = await dbg.sendCommand('DOM.getDocument');
    const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '.composer' });
    if (nodeId) {
      const m = await dbg.sendCommand('CSS.getMatchedStylesForNode', { nodeId });
      report.metrics.cardRules = m.matchedCSSRules.map(x => ({ sel: x.rule.selectorList.text, props: x.rule.style.cssProperties.filter(p => /radius|border|shadow|background|overflow|padding/.test(p.name) && p.value).map(p => p.name + ': ' + p.value).join('; ') })).filter(x => x.props);
    }
    dbg.detach();
    for (const width of [1000, 420]) for (const t of ['dark', 'light']) for (const [surface, clean] of [['full', false], ['window', false], ['full', true]]) {
      win.setContentSize(width, 800);
      await run(`layoutFixture.showFolderComposer(${clean}, true, ${js(surface)})`); await sleep(500);
      await theme(t); await sleep(250);
      const label = `${clean ? 'new' : 'active'}-${surface}-${t}-${width}`;
      const g = await geometry();
      report.metrics[label] = g;
      if (g.row) {
        check(label + ': foot row is outside the card', !g.rowInsideCard, g);
        // A new chat's card is glass: nothing may sit behind it. Elsewhere the drawer tucks under.
        check(label + (clean ? ': drawer starts at the glass card\'s edge' : ': drawer starts under the card') + ' and ends below it', !!g.drawer && (clean ? Math.abs(g.drawer.top - g.card.bottom) <= 1 : g.drawer.top < g.card.bottom) && g.drawer.bottom > g.card.bottom + 20, g);
        check(label + ': drawer is narrower than the card', !!g.drawer && g.drawer.left > g.card.left && g.drawer.right < g.card.right, g);
      }
      check(label + ': no page overflow', !g.overflow, g);
      // Drawer chips paint 24px tall inside a 28px box, so the pointer target stays 28px.
      const chips = await run(`(() => [...document.querySelectorAll('[data-composer-drawer] [data-composer-mode-row] :is(.lifted-chip, .composer-permissions, .context-bar)')].map(c => {
        const b = c.getBoundingClientRect(), cs = getComputedStyle(c);
        return { box: Math.round(b.height), painted: Math.round(b.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth)), clip: cs.backgroundClip };
      }))()`);
      if (chips.length) check(label + ': drawer chips paint 24px in a 28px target', chips.every(c => c.box === 28 && c.painted === 24 && c.clip === 'padding-box'), chips);
      await shot(label);
    }
    report.background = { visible: win.isVisible(), focusable: win.isFocusable(), bounds: win.getBounds() };
  } catch (e) { report.failure = String(e.stack || e); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ failure: report.failure, errors: report.errors, captures: report.captures.length, cardRules: report.metrics.cardRules }, null, 2));
  win.destroy();
  app.exit(report.failure ? 1 : 0);
});
