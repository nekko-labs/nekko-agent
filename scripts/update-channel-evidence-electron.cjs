// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop.
const {app,BrowserWindow,session,screen}=require('electron');const fs=require('node:fs'),path=require('node:path');
const dir=process.env.NEKKO_EVIDENCE_DIR,kind=process.env.NEKKO_EVIDENCE_KIND,profile=fs.mkdtempSync(path.join(dir,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
const report={kind,revision:process.env.NEKKO_EVIDENCE_REVISION,checks:[],errors:[],captures:[]};const sleep=ms=>new Promise(r=>setTimeout(r,ms));const H=760;
app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((r,done)=>done({cancel:!/^(file:|data:|blob:)/.test(r.url)}));session.defaultSession.setPermissionRequestHandler((w,p,d)=>d(false));session.defaultSession.setPermissionCheckHandler(()=>false);
const left=Math.min(...screen.getAllDisplays().map(d=>d.bounds.x));const win=new BrowserWindow({width:1280,height:H,useContentSize:true,show:false,focusable:false,skipTaskbar:true,x:left-5000,y:-3000,title:'Isolated update channel evidence',webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.on('focus',()=>report.errors.push('OS focus taken'));win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('console-message',e=>{if(e.level==='error')report.errors.push(e.message)});
const run=s=>win.webContents.executeJavaScript(s,true);
const stable=()=>run(`(async()=>{await document.fonts.ready;let last='',n=0;for(let i=0;i<180;i++){await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const x=JSON.stringify([document.documentElement.dataset.theme,innerWidth,innerHeight,scrollY,[...document.querySelectorAll('label,input,button,select')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})]);n=x===last?n+1:0;last=x;if(n>=6)return true}throw Error('unstable frames')})()`);
const resize=async width=>{win.setContentSize(width,H);for(let i=0;i<6;i++){await sleep(100);const v=await run("({w:innerWidth,h:innerHeight})");if(v.w===width&&v.h===H)return;const b=win.getBounds();win.setBounds({...b,width:b.width+width-v.w,height:b.height+H-v.h})}throw Error('viewport mismatch')};
const capture=async name=>{await stable();await win.capturePage(undefined,{stayHidden:true,stayAwake:true});await stable();const image=await win.capturePage(undefined,{stayHidden:true,stayAwake:true});if(image.isEmpty())throw Error('empty capture');const file=path.join(dir,name+'.png');fs.writeFileSync(file,image.toPNG());report.captures.push({file,size:image.getSize()})};
const check=async(name,s)=>{try{report.checks.push({name,passed:!!await run(s)})}catch(e){report.checks.push({name,passed:false,error:String(e)})}};
// React listens for input/change on the select; set the value through the native setter so it sees the change.
// One fixed script per channel, so no script is built from a value.
const CHOOSE={nightly:"(()=>{const s=document.querySelector('#update-channel');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,'nightly');s.dispatchEvent(new Event('change',{bubbles:true}));return true})()",stable:"(()=>{const s=document.querySelector('#update-channel');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,'stable');s.dispatchEvent(new Event('change',{bubbles:true}));return true})()"};
const choose=v=>run(CHOOSE[v]);
const THEME={light:"document.documentElement.dataset.theme='light'",dark:"document.documentElement.dataset.theme='dark'"};
try{await win.loadFile(path.join(dir,'index.html'));win.showInactive();await sleep(800);await stable();
for(const width of [1280,480])for(const theme of ['light','dark']){await resize(width);await run(THEME[theme]);await stable();const label=`${width}-${theme}`;
await check(label+' no horizontal overflow',`document.documentElement.scrollWidth<=innerWidth+1`);
if(kind==='after'){
await check(label+' channel row defaults to Stable',`document.querySelector('#update-channel').value==='stable'&&document.body.innerText.includes('Daily updates after a day on Nightly')`);
await capture(`updates-stable-${label}`);
await choose('nightly');await sleep(200);
await check(label+' choosing Nightly saves updates.channel',`document.querySelector('[data-channel]').dataset.channel==='nightly'&&document.body.innerText.includes("Every night's build")`);
await check(label+' the app toggle is kept',`document.querySelector('[role=switch][aria-label="App updates"]').getAttribute('aria-checked')==='true'`);
await capture(`updates-nightly-${label}`);
await choose('stable');await sleep(200);
}else{
await check(label+' no channel row before',`!document.querySelector('#update-channel')`);
await capture(`updates-${label}`);
}}
report.background={focused:win.isFocused(),bounds:win.getBounds()};
}catch(e){report.errors.push(String(e));try{await capture('failure-debug')}catch{}}finally{fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(kind,JSON.stringify({checks:report.checks.length,failed:report.checks.filter(x=>!x.passed),errors:report.errors,captures:report.captures.length},null,2));win.destroy();app.exit(report.errors.length||report.checks.some(c=>!c.passed)?1:0)}});
