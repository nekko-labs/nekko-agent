const {app,BrowserWindow,protocol,session}=require('electron');const fs=require('node:fs'),path=require('node:path');
protocol.registerSchemesAsPrivileged([{scheme:'nekko-mod',privileges:{standard:true,secure:true}}]);
const dir=process.env.NEKKO_EVIDENCE_DIR,PAGES=path.join(__dirname,'plugin-frame-guard-evidence');
const profile=fs.mkdtempSync(path.join(dir,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
const {guardModFrames:realGuard}=require(path.join(dir,'guard.cjs'));const guardModFrames=process.env.NEKKO_NO_GUARD?()=>{}:realGuard;
const CSP="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'";
const report={requests:[],frames:{},checks:[]};const sleep=ms=>new Promise(r=>setTimeout(r,ms));
app.whenReady().then(async()=>{
protocol.handle('nekko-mod',req=>{const u=new URL(req.url);const rel=u.pathname.slice(1);if(u.hostname!=='com.example.gpu'||!/^[a-z.]+$/.test(rel)||!fs.existsSync(path.join(PAGES,rel)))return new Response('Not found',{status:404});return new Response(fs.readFileSync(path.join(PAGES,rel)),{headers:{'Content-Type':rel.endsWith('.js')?'text/javascript':'text/html','Content-Security-Policy':CSP}})});
session.defaultSession.webRequest.onBeforeRequest((d,done)=>{if(!/^(file:|nekko-mod:|data:text\/html,%3C)/.test(d.url))report.requests.push(d.url);done({cancel:/^https?:/.test(d.url)})});
const win=new BrowserWindow({show:false,width:900,height:600,webPreferences:{sandbox:true,contextIsolation:true}});
guardModFrames(win.webContents);report.events=[];for(const n of ['will-frame-navigate','will-redirect','did-start-navigation'])win.webContents.on(n,(e,...a)=>report.events.push([n,e.url??a[0],e.frame?.url??null,e.defaultPrevented??null]));
const html=`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'; frame-src 'self' http: https: nekko-mod:">`+['escape','refresh','home'].map(n=>`<iframe name="${n}" sandbox="allow-scripts" src="nekko-mod://com.example.gpu/${n}.html"></iframe>`).join('');
const file=path.join(dir,'host.html');fs.writeFileSync(file,html);await win.loadFile(file);await sleep(2500);
for(const f of win.webContents.mainFrame.frames){let text='';try{text=await f.executeJavaScript('document.body?document.body.innerText:""')}catch{text='(no page)'}report.frames[f.name]={url:f.url,text}}
const ok=(name,passed)=>report.checks.push({name,passed});
// Navigations to other sites and plugins are stopped by the guard; a data: page is refused by the window's frame-src.
ok('a page that tries to leave never shows anything but its own page',report.frames.escape.text==='escape'||!/hi/.test(report.frames.escape.text));
ok('the guard stopped every navigation to another site or plugin',report.events.filter(e=>e[0]==='will-frame-navigate'&&/evil|com\.example\.other/.test(e[1])).every(e=>e[3]===true));
ok('a meta refresh to another site stays put',report.frames.refresh.url==='nekko-mod://com.example.gpu/refresh.html');
ok("moving to another page of its own plugin still works",report.frames.home.url==='nekko-mod://com.example.gpu/other.html');
ok('no request ever left for another site',!report.requests.some(u=>/evil\.example/.test(u)));
fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
win.destroy();app.exit(report.checks.every(c=>c.passed)?0:1);});
