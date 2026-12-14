// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop. (#4339)
const {app,BrowserWindow,session,screen}=require('electron');const fs=require('node:fs'),path=require('node:path');
const dir=process.env.NEKKO_EVIDENCE_DIR,kind=process.env.NEKKO_EVIDENCE_KIND,profile=fs.mkdtempSync(path.join(dir,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
const report={kind,revision:process.env.NEKKO_EVIDENCE_REVISION,checks:[],errors:[],captures:[]};const sleep=ms=>new Promise(r=>setTimeout(r,ms));const H=820;
app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((r,done)=>done({cancel:!/^(file:|data:|blob:)/.test(r.url)}));session.defaultSession.setPermissionRequestHandler((w,p,d)=>d(false));session.defaultSession.setPermissionCheckHandler(()=>false);
const left=Math.min(...screen.getAllDisplays().map(d=>d.bounds.x));const win=new BrowserWindow({width:1280,height:H,useContentSize:true,show:false,focusable:false,skipTaskbar:true,x:left-5000,y:-3000,title:'Isolated catalog browse evidence',webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.on('focus',()=>report.errors.push('OS focus taken'));win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('console-message',e=>{if(e.level!=='error'||/ResizeObserver loop/.test(e.message))return;report.errors.push(e.message)});
const run=s=>win.webContents.executeJavaScript(s,true);
const stable=()=>run(`(async()=>{await document.fonts.ready;let last='',n=0;for(let i=0;i<180;i++){await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const x=JSON.stringify([document.documentElement.dataset.theme,innerWidth,innerHeight,scrollY,document.body.innerText.length,[...document.querySelectorAll('label,input,button')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})]);n=x===last?n+1:0;last=x;if(n>=6)return true}throw Error('unstable frames')})()`);
const capture=async name=>{await stable();await win.capturePage(undefined,{stayHidden:true,stayAwake:true});await stable();const image=await win.capturePage(undefined,{stayHidden:true,stayAwake:true});if(image.isEmpty())throw Error('empty capture');const file=path.join(dir,name+'.png');fs.writeFileSync(file,image.toPNG());report.captures.push({file,size:image.getSize()})};
const check=async(name,s)=>{try{report.checks.push({name,passed:!!await run(s)})}catch(e){report.checks.push({name,passed:false,error:String(e)})}};
const rail="[...document.querySelector('nav').querySelectorAll('[data-rail-item]')].map(e=>e.dataset.railItem)";
try{await win.loadFile(path.join(dir,'index.html'));win.showInactive();await sleep(800);await stable();
for(const theme of ['light','dark']){await run(`evidence.theme('${theme}')`);
await run("evidence.view('plugins')");await sleep(600);await stable();
if(kind==='after'){
await check(theme+' From Nekko lists the catalog',`!!document.querySelector('[data-plugin-catalog]')&&document.querySelectorAll('[data-catalog-plugin]').length===3`);
await check(theme+' Install, Update and Needs a newer Nekko Agent',`(()=>{const t=id=>document.querySelector('[data-catalog-plugin="'+id+'"]').parentElement.innerText;return t('nekko.dusk').includes('Install')&&t('nekko.paper').includes('Update')&&t('nekko.gpu-monitor').includes('Needs a newer Nekko Agent')})()`);
await check(theme+' no horizontal overflow',`document.documentElement.scrollWidth<=innerWidth+1`);
await run("document.querySelector('[data-plugin-catalog]').scrollIntoView({block:'start'})");await sleep(300);
await capture(`catalog-list-${theme}`);
await run("[...document.querySelectorAll('[data-catalog-add]')].find(b=>b.innerText.trim()==='Install').click()");await sleep(600);await stable();
await check(theme+' consent says it is from Nekko catalog',`document.body.innerText.includes("From Nekko's catalog")&&!document.body.innerText.includes('Not verified by Nekko')`);
await capture(`catalog-consent-${theme}`);
await run("[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Cancel')?.click()");await sleep(300);
}else{
await check(theme+' no catalog before',`!document.querySelector('[data-plugin-catalog]')`);
await capture(`plugins-page-${theme}`);}}
report.background={focused:win.isFocused(),bounds:win.getBounds()};
}catch(e){report.errors.push(String(e));try{await capture('failure-debug')}catch{}}finally{fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(kind,JSON.stringify({checks:report.checks.length,failed:report.checks.filter(x=>!x.passed),errors:report.errors,captures:report.captures.length},null,2));win.destroy();app.exit(report.errors.length||report.checks.some(c=>!c.passed)?1:0)}});
