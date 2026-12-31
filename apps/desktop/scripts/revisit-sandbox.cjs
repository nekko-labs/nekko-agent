// Run with NEKKO_LAYOUT_SANDBOX=revisit-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// The real App and a slow synthetic computer. A page switch must not pile up more reads of the same data.
const { app, BrowserWindow, session } = require('electron');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.on('console-message', e => { if (e.level === 'error') console.log(e.message.slice(0, 180)); });
  const run = s => wc.executeJavaScript(s);
  await win.loadFile(path.join(out, 'index.html'));
  for (let i = 0; i < 80 && !await run('!!window.layoutFixture'); i++) await sleep(100);
  await sleep(700);
  wc.debugger.attach();
  const cdp = method => wc.debugger.sendCommand(method);
  await run(`(() => {
    document.querySelector('.zones-intro button[aria-label="Close"]')?.click();
    const { bridge, store } = layoutFixture;
    const flows = Array.from({length:20}, (_,i) => ({id:'w'+i, name:'Briefing '+i, enabled:false, createdAt:1, updatedAt:1, steps:[], triggers:[]}));
    window.counts = { workflows:0, runners:0, remote:0, pending:0, peak:0, listeners:0 };
    bridge.listWorkflows = async () => { counts.workflows++; return { workflows: structuredClone(flows), runs:[] }; };
    bridge.listRunners = async () => { counts.runners++; return []; };
    bridge.onWorkflowsUpdated = bridge.onRunnersChanged = () => { counts.listeners++; return () => counts.listeners--; };
    bridge.computerRead = async () => { counts.remote++; counts.peak = Math.max(counts.peak, ++counts.pending); await new Promise(r => setTimeout(r, 5000)); counts.pending--; return []; };
    const computers = [{ id:'test', name:'Laptop', state:'online', change:true, read:true }];
    bridge.listComputers = async () => computers;
    store.setState({ computers });
    window.visit = async (view, selector) => {
      const start = performance.now();
      store.getState().setView(view);
      do {
        await new Promise(requestAnimationFrame);
        if (performance.now() - start > 3500) throw Error('Missing ' + selector + ': ' + document.body.innerText.slice(0,300));
      } while (!document.querySelector(selector)?.getClientRects().length);
      await new Promise(requestAnimationFrame);
      return Math.round(performance.now() - start);
    };
  })()`);
  for (const map of [false, true]) {
    await run(`layoutFixture.store.setState(s => ({settings:{...s.settings,experimental:{newAutomations:${map}}}}))`);
    await sleep(250);
    const before = await run('({...counts})');
    for (let lap = 1; lap <= 10; lap++) {
      const there = await run(`visit('workflows','${map ? '[data-flow-page]' : '[data-workflow-row]'}')`);
      await sleep(85);
      const back = await run(`visit('command','main .msg-ai, main textarea, main [contenteditable]')`);
      await sleep(85);
      if ([1,5,10].includes(lap)) {
        await cdp('HeapProfiler.collectGarbage');
        console.log(map ? 'Map' : 'List', lap, await run('({...counts})'), await cdp('Memory.getDOMCounters'));
      }
      console.log('ms', there, back);
    }
    const delta = await run(`Object.fromEntries(Object.keys(counts).map(k => [k, counts[k]-(${JSON.stringify(before)})[k]]))`);
    console.log('delta', delta);
    if (delta.listeners || delta.workflows !== 10 || delta.runners !== 10 || (map && delta.peak !== 2)) throw Error('Duplicate reads or listeners left on the page');
  }
  wc.debugger.detach();
  app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
