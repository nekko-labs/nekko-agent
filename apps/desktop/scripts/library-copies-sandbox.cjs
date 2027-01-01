// NEKKO_LAYOUT_SANDBOX=library-copies-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// Hidden full App with a synthetic Cloud bridge and no network or personal files.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, width: 1280, height: 800, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = s => win.webContents.executeJavaScript(s);
  win.webContents.on('console-message', e => { if (e.level === 'error') console.error(e.message.slice(0, 150)); });
  await win.loadFile(path.join(out, 'index.html'));
  for (let i = 0; i < 80 && !await run('!!window.layoutFixture'); i++) await sleep(100);
  await sleep(500);
  await run(`(() => {
    document.querySelector('.zones-intro button[aria-label="Close"]')?.click();
    localStorage.setItem('nekko.libraryIntroSeen', '1');
    const { bridge, store, records, putCachedSession } = layoutFixture, now = Date.now();
    const folder = '/data/cloud/library/0123456789abcdef0123456789abcdef/';
    const remote = ['Expenses.md','Launch.txt','Revision.md','Forest.png','Lake.png','Original.png'].map((name, i) => ({ id: 'file'+i, deviceId:'2', device:'Laptop', path: i===5 ? '/other/'+name : folder+name, originalPath:'/other/'+name, title:name.split('.')[0], kind:i<3?'doc':'image', chat:'Travel', modifiedAt:now-i, size:1024, thumbOnly:i===5 }));
    const status = {signedIn:true, sync:{enabled:true,phase:'idle'}, library:{on:true, files:{},remote}};
    window.reports = []; window.reads = []; window.batches = [];
    for (const file of remote.slice(3, 5)) Object.assign(file, {fileRevision: 1, previewRevision: 3});
    bridge.libraryPreviews = async items => {
      batches.push(items.map(f => f.id));
      return Object.fromEntries(items.map(f => [f.id, picture(remote.find(r => f.id === r.id).title)]));
    };
    const pic = document.createElement('canvas'); pic.width=600; pic.height=400;
    const pen = pic.getContext('2d');
    const picture = name => {
      const sky = pen.createLinearGradient(0,0,0,400); sky.addColorStop(0,name.includes('Lake')?'#23729d':'#cf7767'); sky.addColorStop(1,'#ffdf91'); pen.fillStyle=sky; pen.fillRect(0,0,600,400);
      pen.fillStyle='#fffad8'; pen.beginPath(); pen.arc(380,145,60,0,7); pen.fill();
      for(let n=0;n<3;n++){pen.fillStyle=['#577c8d','#265465','#1c384e'][n];pen.beginPath();pen.moveTo(0,400);for(let i=0;i<=6;i++)pen.lineTo(i*100,190+50*n+Math.sin(i*2+n)*55);pen.lineTo(600,400);pen.fill()}
      return pic.toDataURL();
    };
    bridge.cloudStatus = async () => status;
    bridge.librarySync = async files => { reports.push(files); return status; };
    bridge.libraryThumbGet = async () => null;
    bridge.libraryThumbPut = async () => {};
    bridge.listDir = async () => {throw Error('fixture')};
    bridge.listComments = async () => [];
    bridge.readFile = async p => {
      reads.push(p);
      if (p === '/work/Local.png') await new Promise(r => setTimeout(r, 1600));
      if (p.endsWith('png')) return {binary:true, imageDataUrl:picture(p)};
      return {binary:false,content:'# ' + p.split('/').pop().split('.')[0] + '\\n\\nPlanning for the next trip.\\n\\n## Suggested itinerary\\n\\nDay one: Arrive at the lake in the evening.\\n\\nDay two: Explore the forest and head home.'};
    };
    records.forEach((s,i) => {s.messages = i ? [] : [{id:'q',role:'user',content:'Create a picture',createdAt:now-500},{id:'a',role:'assistant',content:'[Local](/work/Local.png)',createdAt:now}]; putCachedSession(s); });
    store.getState().refreshSessions();
    store.getState().setView('artifacts');
  })()`);
  await sleep(4200);
  const result = await run(`({ pictures:[...document.querySelectorAll('[data-library-tile] .library-live-image')].filter(i=>i.naturalWidth>0).length, reads, batches, sent: reports.map(files=>files.map(f=>[f.path,f.thumbnailData?.slice(0,23),f.thumbnailData?.length])) })`);
  console.log(JSON.stringify(result));
  const baseline = process.env.NEKKO_LIBRARY_BASELINE === '1';
  fs.writeFileSync(path.join(out, baseline ? 'before.png' : 'after.png'), (await win.capturePage(undefined,{stayHidden:true})).toPNG());
  if (!baseline && (result.pictures !== 6 || result.batches.flat().sort().join() !== 'file3,file4' || result.reads.some(p=>p.startsWith('/other') || /Forest|Lake/.test(p)) || !result.sent.flat().some(([p,url,n]) => p === '/work/Local.png' && url === 'data:image/webp;base64,' && n <= 12000) || result.sent.flat().some(([p]) => p !== '/work/Local.png'))) throw Error('Check previews and late local upload');
  app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
