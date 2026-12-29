// Run on > Fleet and the Fleet management page (#5130): the Run on menu with Fleet ready,
// chosen (the router sizes each task, #5220), and locked; a Fleet send that no computer can handle, queued; and the
// Fleet page's four tabs; and its map with set hours and 2,400 computers (#5856, #5796); Fleet's opening and guided setup (#5793), the agent chat and its setup card (#5225). Real ChatPane and FleetView via the layout fixture; synthetic
// bridge only. Hidden, off-screen, non-focusable; renderer input only.
//   NEKKO_LAYOUT_SANDBOX=fleet-run-on-sandbox.cjs NEKKO_TEST_LABEL=after node apps/desktop/scripts/layout-evidence-integration.cjs
// Baseline: add NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=before. PNGs land in .shots/fleet-run-on.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const before = !!process.env.NEKKO_TEST_SOURCE;
const prefix = before ? 'before-' : 'after-';
const shots = path.resolve(out, '../../../.shots/fleet-run-on');
fs.mkdirSync(shots, { recursive: true });
useProfile(app, out, { sessionData: true });
app.disableHardwareAcceleration();
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { before, checks: [], captures: [], errors: [], notes: {} };
// Studio is reached through a relay its owner runs, which unlocks Fleet on a free plan.
const OWN = 'wss://relay.example.com';
const STUDIO = { id: 'studio', name: 'Studio', color: 1, state: 'online', route: 'lan', read: true, change: true, relayUrl: OWN, alts: [], pairedAt: 1 };
const MINI = { id: 'mini', name: 'Home mini', icon: 'server', color: 2, state: 'online', route: 'lan', read: true, change: true, relayUrl: OWN, alts: [], pairedAt: 1 };
const LAB = { id: 'lab', name: 'Build VM', icon: 'cloud', color: 3, state: 'offline', route: null, read: true, change: true, relayUrl: OWN, alts: [], pairedAt: 1 };
const CLOUD = 'wss://nekko-agent-relay.fly.dev';
const SAVED = {
  preference: 'Balanced',
  forms: { lab: 'vm' },
  hosts: {
    studio: { model: 'qwen3-32b', tier: 'Heavy', dedicated: true },
    mini: { model: 'qwen3-8b', tier: 'Quick', dedicated: false },
    lab: { model: 'qwen3-14b', tier: 'Standard', dedicated: true, paused: true },
  },
  queue: [{ id: 'qseed', sessionId: 'qs', text: 'Migrate the billing tables to the new schema', effort: 'Heavy', at: Date.now() - 120e3 }],
  placements: [
    { sessionId: 'p1', hostId: 'mini', hostName: 'Home mini', effort: 'Quick', reason: 'Free, takes Quick tasks and has qwen3-8b loaded.', title: 'Summarize meeting notes', at: Date.now() - 3600e3 },
    { sessionId: 'p2', hostId: 'studio', hostName: 'Studio', effort: 'Heavy', reason: 'Free, takes Heavy tasks and has qwen3-32b loaded.', title: 'Refactor the search index', at: Date.now() - 600e3 },
  ],
};

app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1300, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('show', () => report.errors.push('Became visible'));
  win.on('focus', () => report.errors.push('Took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push('console: ' + String(e.message).slice(0, 300)); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const has = sel => run(`!!document.querySelector(${js(sel)})`);
  const wait = async sel => { for (let i = 0; i < 80; i++) { if (await has(sel)) return; await sleep(100); } throw Error('Missing ' + sel); };
  const click = sel => run(`document.querySelector(${js(sel)}).click()`);
  const check = (name, value) => { report.checks.push({ name, value: !!value }); };
  const rectOf = sel => run(`(()=>{const e=document.querySelector(${js(sel)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()`);
  const crop = (rects, pad = 8) => {
    const r = rects.filter(Boolean);
    const x0 = Math.max(0, Math.floor(Math.min(...r.map(a => a.x)) - pad)), y0 = Math.max(0, Math.floor(Math.min(...r.map(a => a.y)) - pad));
    const x1 = Math.ceil(Math.max(...r.map(a => a.x + a.width)) + pad), y1 = Math.ceil(Math.max(...r.map(a => a.y + a.height)) + pad);
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  };
  const shot = async (name, rect) => {
    // The fixture's bridge has no to-do book, and says so over the page.
    await run(`document.querySelectorAll('button[aria-label=Dismiss]').forEach(b=>b.click())`);
    await sleep(250);
    await win.capturePage(rect, { stayHidden: true }); // first capture can be stale on a hidden window
    await sleep(100);
    const file = path.join(shots, prefix + name + '.png');
    fs.writeFileSync(file, (await win.capturePage(rect, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const setComputers = (list) => run(`(()=>{layoutFixture.store.setState({computers:${js(list)}})})()`);
  const tab = async (label) => { await run(`[...document.querySelectorAll('[data-fleet-page] [role=tab]')].find(b=>b.textContent.trim()===${js(label)}).click()`); await sleep(400); };
  try {
    win.setContentSize(1300, 900);
    await win.loadURL('about:blank');
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    await sleep(900);
    // Fleet's saved state for whichever profile the fixture runs as.
    await run(`(()=>{const p=layoutFixture.store.getState().settings?.activeProfileId ?? 'default';localStorage.setItem('fleet:'+p, ${js(JSON.stringify(SAVED))});})()`);
    // The App loads Fleet state once at start, so seed it and load again.
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    await sleep(900);
    // Nothing is free: every computer reports a chat in progress, so a Fleet send must keep the draft.
    await run(`(()=>{const busy={chatActive:true,userActive:false,strain:[]};window.nekko.fleetActivity=async()=>busy;window.nekko.computerRead=async()=>busy;window.nekko.cloudStatus=async()=>({signedIn:false,account:null});})()`).catch(e => report.notes.bridge = String(e));
    // Fleet is an experiment: turn its page on, as Settings > Experimental would.
    const fleetOn = () => run(`(async()=>{const s=layoutFixture.store;const st=s.getState().settings;const next=await window.nekko.updateSettings({experimental:{...(st.experimental||{}),fleet:true}});s.setState({settings:{...st,...next}})})()`);
    await fleetOn();
    // NEKKO_FLEET_PART=page checks the Fleet page alone.
    if (process.env.NEKKO_FLEET_PART !== 'page') {
    await run(`layoutFixture.composerSeed = (r) => { r.messages = []; window.__chatRecord = r; }; 0`);
    await run(`layoutFixture.showFolderComposer(false, true, 'full', '')`);
    await wait('.composer'); await sleep(600);
    await fleetOn();
    await setComputers([STUDIO, MINI, LAB]);
    await sleep(500);
    await wait('[data-composer-mode-row]');
    // Run on is in the Configurations panel.
    const openRunOn = async () => { if (!(await has('[data-run-on]'))) await click('button[aria-label^="Configurations:"]'); await wait('[data-run-on]'); await sleep(200); };
    await openRunOn();

    // 1. Run on, Fleet ready.
    await click('[data-run-on]');
    await wait('[data-run-on-menu]'); await sleep(400);
    if (!before) check('Fleet leads the Run on menu', await run(`document.querySelector('[data-run-on-menu] [data-run-on-fleet]')?.dataset.runOnFleet==='ready'`));
    await shot('1-run-on-ready', crop([await rectOf('[data-run-on-menu]'), await rectOf('.composer')], 12));

    if (!before) {
      // 2. Fleet chosen: the chip says Fleet and task size appears.
      await click('[data-run-on-choice="fleet"]'); await sleep(400);
      check('no task size to choose: the router sizes it', !(await has('[data-run-on-menu] [role=radiogroup]')));
      check('the chip reads Fleet', await run(`(()=>{const c=document.querySelector('[data-run-on]');return c.dataset.runOn==='fleet'&&c.textContent.trim().startsWith('Fleet')&&!c.textContent.includes('Auto')})()`));
      await shot('2-run-on-fleet-chosen', crop([await rectOf('[data-run-on-menu]'), await rectOf('.composer')], 12));
      await click('[data-run-on]'); await sleep(300);

      // 3. Send when no computer can handle it: the prompt waits in the queue (#5217), and Cancel gives it back.
      await run(`(()=>{const ed=document.querySelector('.composer textarea, .composer [contenteditable]');ed.focus();if(ed.tagName==='TEXTAREA'){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(ed,'Refactor the search index and add regression tests.');ed.dispatchEvent(new Event('input',{bubbles:true}));}else{document.execCommand('insertText',false,'Refactor the search index and add regression tests.');}})()`);
      await sleep(300);
      await run(`(()=>{const ed=document.querySelector('.composer textarea, .composer [contenteditable]');ed.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));})()`);
      for (let i = 0; i < 80; i++) { if (await has('[data-fleet-queued]')) break; await sleep(100); }
      const draftNow = () => run(`(document.querySelector('.composer textarea')?.value ?? document.querySelector('.composer [contenteditable]')?.textContent ?? '')`);
      check('none available: the prompt is queued', await has('[data-fleet-queued] [data-fleet-cancel]'));
      check('none available: says so in words', (await run(`document.querySelector('[data-fleet-queued]')?.textContent ?? ''`)).includes('No computer that can handle this is available'));
      check('queued: the composer is clear', !(await draftNow()).includes('Refactor the search'));
      await shot('3-fleet-queued', crop([await rectOf('.composer'), await rectOf('[data-fleet-queued]')], 12));
      await click('[data-fleet-cancel]'); await sleep(400);
      check('Cancel puts the prompt back', (await draftNow()).includes('Refactor the search') && !(await has('[data-fleet-queued]')));
      await setComputers([STUDIO, MINI, LAB].map(c => ({ ...c, relayUrl: CLOUD })));
      await sleep(300);
      await openRunOn();
      await click('[data-run-on]');
      await wait('[data-run-on-menu]'); await sleep(500);
      check('Fleet is locked with both ways in', await has('[data-run-on-fleet="locked"] [data-fleet-see-plans]') && await has('[data-run-on-fleet="locked"] [data-fleet-own-server]'));
      check('named computers still work while locked', !(await run(`document.querySelector('[data-run-on-choice="studio"]').disabled`)));
      await shot('4-run-on-locked', crop([await rectOf('[data-run-on-menu]'), await rectOf('.composer')], 12));
      await click('[data-run-on]'); await sleep(300);
      await setComputers([STUDIO, MINI, LAB]);
    }
    }

    // 5. The Fleet page, in the full App (showFolderComposer mounts the composer alone).
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    await sleep(900);
    await run(`(()=>{const busy={chatActive:false,userActive:false,strain:[]};window.nekko.fleetActivity=async()=>({...busy,form:'laptop'});const form={studio:'desktop',mini:'desktop',lab:'vm'};window.nekko.listRunners=async()=>[{config:{id:'r1'},slots:[{state:'running',vm:'v1',job:{job:'desktop tests',repo:'acme/app'}}]}];window.nekko.computerRead=async(id,what)=>what==='workflows:list'?(id==='studio'?[{id:'w1',name:'Review pull requests',enabled:true,lastStatus:'running'}]:[]):what==='tasks:list'?(id==='mini'?[{id:'n1',title:'Nightly tests',status:'active',nextRunAt:Date.now()+36e5,waitingSince:Date.now()-6e5}]:[{id:'n2',title:'Dependency review',status:'active',nextRunAt:Date.now()+72e5}]):id==='studio'?{...busy,form:form[id],chatActive:true}:{...busy,form:form[id]};window.nekko.computerEngineStatus=async(id)=>({running:true,resident:[{id:id==='studio'?'qwen3-32b':'qwen3-8b'}]});})()`).catch(e => report.notes.bridge2 = String(e));
    await fleetOn();
    await setComputers([STUDIO, MINI, LAB]);
    await run(`layoutFixture.store.getState().setView('fleet')`);
    await sleep(900);
    if (!before) {
      await wait('[data-fleet-page]');
      check('Fleet page has no prompt box', !(await has('[data-fleet-page] textarea')));
      await sleep(600);
      await shot('5-fleet-map', await rectOf('[data-fleet-page]'));
      const doing = await run(`document.querySelector('[data-fleet-now]')?.textContent ?? ''`);
      check('the whole fleet lists its automations and CI jobs', doing.includes('Review pull requests') && doing.includes('desktop tests'));
      // The map (#5856): every computer is on it, a click picks one, and its hours are set beside it (#5796).
      const drawn = () => run(`Number(document.querySelector('[data-fleet-map] canvas').dataset.drawn)`);
      check('the map draws every computer', (await drawn()) === 4);
      const press = (key) => run(`document.querySelector('[data-fleet-map] canvas').dispatchEvent(new KeyboardEvent('keydown',{key:${js(key)},bubbles:true}))`);
      const box = await rectOf('[data-fleet-map]');
      const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      let hit = null;
      for (let i = 0; i < 24 && !hit; i++) {
        const dx = -250 + (i % 8) * 70, dy = [-130, 0, 130][Math.floor(i / 8)];
        for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: at.x + dx, y: at.y + dy, button: 'left', clickCount: 1 });
        await sleep(120);
        hit = await run(`(()=>{const p=document.querySelector('[data-fleet-panel]').dataset.fleetPanel;return p==='all'?null:p})()`);
      }
      check('a click on the map picks a computer', hit);
      await press('Escape'); await sleep(200);
      check('Escape goes back to the whole fleet', await has('[data-fleet-panel=all]'));
      const to = async (id) => { await press('Escape'); await sleep(100); for (let i = 0; i < 6 && !(await has('[data-fleet-panel=' + id + ']')); i++) { await press('ArrowRight'); await sleep(100); } if (!(await has('[data-fleet-panel=' + id + ']'))) await run(`[...document.querySelectorAll('[data-fleet-panel] button')].find(b=>b.textContent==='Studio')?.click()`); await sleep(500); };
      await to('studio');
      await shot('5-map-working', await rectOf('[data-fleet-page]'));
      await to('mini');
      await run(`[...document.querySelectorAll('[data-fleet-panel] [role=radio]')].find(b=>b.textContent.trim()==='Set hours').click()`); await sleep(400);
      check('Set hours opens its days and times', await has('[data-fleet-panel] [data-fleet-hours]'));
      await shot('5-map-hours', await rectOf('[data-fleet-page]'));
      await run(`document.documentElement.dataset.theme='light'`); await sleep(300);
      await shot('5-map-light', await rectOf('[data-fleet-page]'));
      await run(`document.documentElement.dataset.theme='dark'`);
      win.setContentSize(620, 900); await sleep(600);
      check('narrow: the panel goes under the map', await run(`document.querySelector('[data-fleet-panel]').getBoundingClientRect().top>=document.querySelector('[data-fleet-map]').getBoundingClientRect().bottom`));
      await shot('5-map-narrow', await rectOf('[data-fleet-page]'));
      win.setContentSize(1300, 900); await sleep(400);
      await press('Escape');
      // A large fleet: how long each redraw takes while it is scrolled, then with all of it in view.
      await run(`(()=>{const read=window.nekko.computerRead;window.nekko.computerRead=async(id,what)=>{const n=Number(String(id).slice(1));return Number.isNaN(n)?read(id,what):what==='tasks:list'?[]:{chatActive:n%4===0,userActive:n%9===1,strain:[],form:['vm','server','laptop','desktop'][n%4]}}})()`);
      await setComputers(Array.from({ length: 2400 }, (_, i) => ({ ...STUDIO, id: 'n' + i, name: 'Computer ' + i, state: i % 13 === 0 ? 'offline' : 'online' })));
      for (let i = 0; i < 100 && (await run(`Number(document.querySelector('[data-fleet-total=working] b').textContent.replace(/\\D/g,''))`)) < 500; i++) await sleep(100);
      const timed = () => run(`new Promise(done=>{const c=document.querySelector('[data-fleet-map] canvas'),raf=window.requestAnimationFrame.bind(window),took=[];let n=0;window.requestAnimationFrame=f=>raf(t=>{const a=performance.now();f(t);took.push(performance.now()-a)});const go=()=>{if(n++>=60){window.requestAnimationFrame=raf;took.sort((a,b)=>a-b);return done({frames:took.length,median:took[took.length>>1],worst:took[took.length-1],drawn:Number(c.dataset.drawn)})}c.dispatchEvent(new WheelEvent('wheel',{deltaY:n%2?24:-24,bubbles:true,cancelable:true}));setTimeout(go,30)};go()})`);
      await shot('5-map-2400', await rectOf('[data-fleet-page]'));
      report.notes.largeOpening = await timed();
      await click('[data-fleet-map-fit]'); await sleep(400);
      report.notes.largeAll = await timed();
      check('Fit shows every one of 2,401 computers', report.notes.largeAll.drawn === 2401);
      check('a redraw stays within a frame', report.notes.largeAll.median < 16);
      await shot('5-map-2400-fit', await rectOf('[data-fleet-page]'));
      await setComputers([STUDIO, MINI, LAB]); await sleep(500);
      await tab('Computers');
      await run(`document.querySelector('[data-fleet-page] input[type=checkbox]').click()`); await sleep(300);
      check('selecting a computer raises the action bar', await has('[data-fleet-bulk]'));
      await shot('6-fleet-computers', await rectOf('[data-fleet-page]'));
      await tab('Allocation');
      await run(`(()=>{const s=document.querySelector('[data-fleet-page] select[aria-label=Computer]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'mini');s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await sleep(400);
      await run(`[...document.querySelectorAll('[data-fleet-page] [role=radio]')].find(b=>b.textContent.includes('Favor dedicated')).click()`); await sleep(300);
      check('favoring one group warns about a bottleneck', await has('[data-fleet-bottleneck]'));
      await shot('7-fleet-allocation', await rectOf('[data-fleet-page]'));
      await tab('Tasks');
      check('Tasks lists the waiting prompt with Cancel', await has('[data-fleet-cancel-queued]'));
      await shot('8-fleet-tasks', await rectOf('[data-fleet-page]'));

      // 9. Fleet setup: a profile that never set Fleet up gets it on the first visit.
      const reload = async () => {
        await win.loadFile(path.join(out, 'index.html'));
        for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
        await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
        await sleep(900);
        await run(`(()=>{const busy={chatActive:false,userActive:false,strain:[]};window.nekko.fleetActivity=async()=>busy;window.nekko.computerRead=async(id)=>id==='studio'?{...busy,chatActive:true}:busy;window.nekko.engineStatus=async()=>({running:true,resident:[{id:'llama3.2-3b'}]});window.nekko.computerEngineStatus=async(id)=>({running:true,resident:id==='studio'?[{id:'qwen3-8b'},{id:'qwen3-32b'}]:[{id:'qwen3-8b'}]});})()`);
        await fleetOn();
        await setComputers([STUDIO, MINI, LAB]);
      };
      await run(`(()=>{const p=layoutFixture.store.getState().settings?.activeProfileId ?? 'default';localStorage.setItem('fleet:'+p, '{}');})()`);
      await reload();
      await run(`layoutFixture.store.getState().setView('fleet')`);
      // 9. The opening (#5793): a few computers, then the whole fleet, then one person's guided steps.
      await wait('[data-fleet-setup="open"]');
      check('the first visit opens with what Fleet is for', await has('[data-fleet-solo]') && await has('[data-fleet-company]'));
      check('it starts close, on computers people recognize', await run(`document.querySelector('[data-fleet-company] svg').dataset.step==='1'`));
      await shot('9-opening-computers', await rectOf('[data-fleet-page]'));
      // Frames of the opening as it plays, for a recording. NEKKO_FLEET_FRAMES=1 keeps them.
      if (process.env.NEKKO_FLEET_FRAMES) {
        const dir = path.join(shots, 'frames'), rect = await rectOf('[data-fleet-page]');
        fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
        await run(`goToOpening = (() => { const b = document.querySelector('[data-fleet-setup-open]'); b.click(); setTimeout(() => b.click(), 60); })()`);
        await sleep(100);
        const start = Date.now();
        for (let n = 0; Date.now() - start < 4000; n++) fs.writeFileSync(path.join(dir, String(Date.now() - start).padStart(5, '0') + '.jpg'), (await win.capturePage(rect, { stayHidden: true })).toJPEG(85));
      }
      for (let i = 0; i < 60 && !(await has('[data-fleet-company] svg[data-step="2"]')); i++) await sleep(100);
      const settled = () => run(`[...document.querySelectorAll('.fleet-near-large')].every(e=>getComputedStyle(e).opacity==='0')&&[...document.querySelectorAll('.fleet-near-small,.fleet-far')].every(e=>getComputedStyle(e).opacity==='1')`);
      for (let i = 0; i < 60 && !(await settled()); i++) await sleep(100);
      check('it ends on the whole fleet, still as computers', await settled());
      await shot('9-opening-fleet', await rectOf('[data-fleet-page]'));
      await click('[data-fleet-solo]'); await wait('[data-fleet-setup="computers"]'); await sleep(400);
      check('with a server of your own, setup goes straight to your computers', (await run(`document.querySelectorAll('[data-fleet-found]').length`)) === 4);
      await shot('10-guide-computers', await rectOf('[data-fleet-page]'));
      await click('[data-fleet-setup-add]'); await sleep(500);
      await run(`layoutFixture.store.getState().setView('fleet')`); await wait('[data-fleet-setup]');
      check('coming back from Settings returns to the same step', await has('[data-fleet-setup="computers"]'));
      await click('[data-fleet-setup-next]'); await wait('[data-fleet-setup="parts"]');
      for (let i = 0; i < 60 && (await has('[data-fleet-setup-next][disabled]')); i++) await sleep(100);
      const value = (label) => run(`document.querySelector('[data-fleet-setup] [role=radiogroup][aria-label=${js(label)}] [aria-checked=true]')?.textContent.trim() ?? null`);
      check('suggested: Studio is always on, this computer when free', (await value('When Studio works')) === 'Always on' && (await value('When This computer works')) === 'When free');
      check('an offline computer has nothing to choose', !(await run(`document.querySelector('[data-fleet-setup-computer=lab] [role=radio]')`)));
      await run(`document.querySelector('[data-fleet-setup-computer=mini] [data-fleet-setup-more]').click()`); await sleep(300);
      await run(`[...document.querySelectorAll('[role=radiogroup][aria-label="Largest task on Home mini"] [role=radio]')].find(b=>b.textContent.trim()==='Quick').click()`); await sleep(200);
      check('nothing changes before Looks good', !(await run(`JSON.parse(localStorage.getItem('fleet:'+(layoutFixture.store.getState().settings?.activeProfileId ?? 'default'))||'{}').hosts?.studio`)));
      await shot('11-guide-parts', await rectOf('[data-fleet-page]'));
      win.setContentSize(620, 900); await sleep(500);
      check('narrow: nothing runs off the side', await run(`(()=>{const g=document.querySelector('.fleet-guide').getBoundingClientRect();return [...document.querySelectorAll('.fleet-guide *')].every(e=>e.getBoundingClientRect().right<=g.right+9)})()`));
      await shot('11-guide-parts-narrow', await rectOf('[data-fleet-page]'));
      win.setContentSize(1300, 900); await sleep(400);
      await run(`document.documentElement.dataset.theme='light'`); await sleep(300);
      await shot('11-guide-parts-light', await rectOf('[data-fleet-page]'));
      await run(`document.documentElement.dataset.theme='dark'`);
      await click('[data-fleet-setup-next]'); await wait('[data-fleet-setup="first"]'); await sleep(900);
      const saved = await run(`JSON.parse(localStorage.getItem('fleet:'+(layoutFixture.store.getState().settings?.activeProfileId ?? 'default'))||'{}')`);
      check('Looks good sets each computer as shown, with the change kept', saved.hosts?.studio?.tier === 'Heavy' && saved.hosts?.studio?.dedicated === true && saved.hosts?.mini?.tier === 'Quick' && !saved.hosts?.lab && saved.setupSeen === true);
      check('a first job is offered', (await run(`document.querySelectorAll('[data-fleet-first-job]:not([disabled])').length`)) === 3);
      await shot('12-guide-first-job', await rectOf('[data-fleet-page]'));
      await run(`document.querySelector('.fleet-guide-foot button').click()`); await sleep(400);
      check('then the map is there', !(await has('[data-fleet-setup]')) && await has('[data-fleet-map]') && await has('[data-fleet-figures]'));
      await shot('13-map', await rectOf('[data-fleet-page]'));
      // Set up stays in the head and opens it again; the agent path starts the fleet-setup skill.
      await click('[data-fleet-setup-open]'); await wait('[data-fleet-setup="computers"]');
      check('Set up opens the steps again, past the opening', true);
      await click('[data-fleet-setup-next]'); await wait('[data-fleet-setup="parts"]');
      await run(`(()=>{window.__sent=[];const n=window.nekko;n.createSession=async()=>({id:'fs1'});n.setSessionOptions=async()=>true;n.sendChat=async(r)=>{window.__sent.push(r)};})()`);
      for (let i = 0; i < 60 && (await has('[data-fleet-setup-agent][disabled]')); i++) await sleep(100);
      await click('[data-fleet-setup-agent]');
      for (let i = 0; i < 50 && !(await run('window.__sent.length')); i++) await sleep(100);
      const sent = await run(`window.__sent[0] ?? null`);
      check('the agent chat runs the built-in fleet-setup skill with what Nekko found', sent?.skill?.name === 'fleet-setup' && sent.text.includes('"name": "Studio"') && sent.text.includes('qwen3-32b') && !/relay\.example/.test(sent.text));

      // A phone asked for Fleet setup here (#5794): the link opens the page on setup, saying so.
      await run(`(()=>{const p=layoutFixture.store.getState().settings?.activeProfileId ?? 'default';localStorage.setItem('fleet:'+p, '{}');})()`);
      await reload();
      await run(`openDeepLink('nekko-agent://fleet/setup')`);
      await wait('[data-fleet-from-phone]'); await sleep(4500);
      check('a phone\'s request opens setup and says where it came from', await has('[data-fleet-setup="open"]'));
      await shot('15-opened-from-phone', await rectOf('[data-fleet-page]'));

      // 14. The agent's reply ends in a setup card to change and apply.
      await reload();
      const reply = 'Studio has a 32B model and nobody was using it, so it can take your heavy work full time. This computer is yours, so it helps with small tasks while you are away. Build VM is offline.\n\n```fleet-setup\n' + JSON.stringify({ preference: 'Balanced', computers: [
        { id: 'studio', name: 'Studio', takesWork: true, model: 'qwen3-32b', role: 'Dedicated', largestTask: 'Heavy', why: 'Nobody was using it' },
        { id: 'here', name: 'This computer', takesWork: true, model: 'llama3.2-3b', role: 'Personal', largestTask: 'Quick', why: 'You use it' },
        { id: 'lab', name: 'Build VM', takesWork: false, model: '', role: 'Dedicated', largestTask: 'Standard', why: 'Offline' },
      ] }) + '\n```';
      await run(`layoutFixture.composerSeed = (r) => { r.title = 'Fleet setup'; r.messages = [{ id: 'u1', role: 'user', content: 'Set up my Fleet', createdAt: Date.now() - 5000, skill: { name: 'fleet-setup', input: 'Set up my Fleet' } }, { id: 'a1', role: 'assistant', content: ${js(reply)}, createdAt: Date.now() - 1000 }]; }; 0`);
      await run(`layoutFixture.showFolderComposer(false, true, 'full', '')`);
      await wait('[data-fleet-setup-card]'); await sleep(500);
      check('a fleet-setup reply shows the setup card', await has('[data-fleet-setup-card] [data-fleet-setup-card-apply]'));
      await shot('14-setup-card-in-chat', crop([await rectOf('[data-fleet-setup-card]')], 160));
      await click('[data-fleet-setup-card-apply]'); await sleep(400);
      const after = await run(`JSON.parse(localStorage.getItem('fleet:'+(layoutFixture.store.getState().settings?.activeProfileId ?? 'default'))||'{}')`);
      check('the card applies to Fleet', after.hosts?.studio?.tier === 'Heavy' && after.hosts?.here?.model === 'llama3.2-3b' && await has('[data-fleet-setup-card] [role=status]'));
    } else {
      await shot('13-overview-marks', await rectOf('[data-fleet-page]'));
      await run(`(()=>{const p=layoutFixture.store.getState().settings?.activeProfileId ?? 'default';localStorage.setItem('fleet:'+p, '{}');})()`);
      await win.loadFile(path.join(out, 'index.html'));
      for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
      await sleep(900); await fleetOn(); await setComputers([STUDIO, MINI, LAB]);
      await run(`layoutFixture.store.getState().setView('fleet')`); await sleep(1200);
      await shot('9-opening-marks', await rectOf('[data-fleet-page]'));
    }
    report.background = { visible: win.isVisible(), focused: win.isFocused(), bounds: win.getBounds() };
    if (report.background.visible || report.background.focused) throw Error('Unsafe window state');
  } catch (e) { report.errors.push(String(e.stack || e)); report.notes.dom = await run(`[...document.querySelectorAll('button')].map(b => (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 30)).join(' | ')`).catch(() => null); }
  finally {
    fs.writeFileSync(path.join(shots, prefix + 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    win.destroy(); app.exit(report.errors.some(e => !/^console:/.test(e)) || report.checks.some(c => !c.value) ? 1 : 0);
  }
});
