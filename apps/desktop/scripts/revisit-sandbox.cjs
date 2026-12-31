// Run with NEKKO_LAYOUT_SANDBOX=revisit-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// The real App and a slow synthetic computer. A page switch must not pile up more reads of the same data.
const { app, BrowserWindow, session } = require('electron');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
const stress = process.env.NEKKO_REVISIT_STRESS === '1';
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
    const stress = ${stress};
    const now = Date.now();
    const flows = Array.from({ length: stress ? 200 : 20 }, (_, i) => ({
      id:'w'+i, name:'Briefing '+i, category:'Work', enabled:stress, createdAt:1, updatedAt:1, lastStatus: stress && i === 0 ? 'failure' : undefined,
      steps: Array.from({ length: stress ? (i === 0 ? 50 : 2) : 0 }, (_, j) => ({
        id:'s'+j, name:'Review '+j, kind:'prompt', run:'Review the daily report.'
      })),
      triggers: stress ? [{id:'t'+i, kind:'schedule', cron:'0 9 * * *'}] : [],
    }));
    const runs = Array.from({ length: stress ? 365 : 0 }, (_, i) => {
      const flow = flows[i % flows.length], startedAt = now - (i + 1) * 86400000;
      return { id:'r'+i, workflowId:flow.id, status:i === 0 ? 'failure' : 'success', triggerKind:'schedule', startedAt, endedAt:startedAt+5000,
        steps:flow.steps.map(s => ({stepId:s.id, status:'success', attempt:1, startedAt, endedAt:startedAt+5000, output:'Done'})) };
    });
    window.counts = { workflows:0, runners:0, remote:0, pending:0, peak:0, listeners:0 };
    bridge.listWorkflows = async () => { counts.workflows++; return structuredClone({workflows:flows, runs}); };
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
    const visits = [], returns = [];
    for (let lap = 1; lap <= 10; lap++) {
      const there = await run(`visit('workflows','${map ? (stress ? '[data-flow-fold], [data-flow-item="here/w0"]' : '[data-flow-page]') : '[data-workflow-row]'}')`);
      visits.push(there);
      await sleep(85);
      if (stress && map && lap === 10) {
        const action = await run(`(async () => {
          const paint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          const start = performance.now();
          const row = '[data-flow-item="here/w0"]';
          if (!document.querySelector(row)) {
            // A person with 200 flows remains folded. Scope to the one needing attention.
            document.querySelector('[data-flow-state="needs"]').click();
            await paint();
          }
          document.querySelector(row).click();
          await paint();
          const open = performance.now();
          const steps = document.querySelectorAll('[data-flow-stop]').length;
          const box = document.querySelector('[data-flow-ask] input');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(box,'Review today');
          box.dispatchEvent(new Event('input',{bubbles:true}));
          await paint();
          if (box.value !== 'Review today') throw Error('Draft lost');
          return { open:Math.round(open-start), steps, type:Math.round(performance.now()-open) };
        })()`);
        console.log('flow', action);
        if (action.steps < 50 || action.open > 1500 || action.type > 500) throw Error('Large flow interaction budget missed');
      }
      const back = await run(`visit('command','main .msg-ai, main textarea, main [contenteditable]')`);
      await sleep(85);
      if ([1,5,10].includes(lap)) {
        await cdp('HeapProfiler.collectGarbage');
        console.log(map ? 'Map' : 'List', lap, await run('({...counts})'), await cdp('Memory.getDOMCounters'));
      }
      returns.push(back);
      console.log('ms', there, back);
    }
    if (stress) {
      const p90 = values => [...values].sort((a,b) => a-b)[8];
      console.log('p90 ms', p90(visits), p90(returns));
      if (p90(visits) > 1500 || p90(returns) > 750) throw Error('Revisit budget missed');
      const hidden = await run('JSON.stringify([counts.workflows,counts.runners,counts.remote,counts.listeners])');
      await sleep(1200);
      if (hidden !== await run('JSON.stringify([counts.workflows,counts.runners,counts.remote,counts.listeners])')) throw Error('Read while hidden');
    }
    const delta = await run(`Object.fromEntries(Object.keys(counts).map(k => [k, counts[k]-(${JSON.stringify(before)})[k]]))`);
    console.log('delta', delta);
    if (delta.listeners || delta.workflows !== 10 || delta.runners !== 10 || (map && (delta.peak !== 2 || !delta.remote))) throw Error('Duplicate reads or listeners left on the page');
  }
  wc.debugger.detach();
  app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
