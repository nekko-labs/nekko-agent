// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop. (#4334)
const {app,BrowserWindow,session,screen}=require('electron');const fs=require('node:fs'),path=require('node:path');
const dir=process.env.NEKKO_EVIDENCE_DIR,kind=process.env.NEKKO_EVIDENCE_KIND,profile=fs.mkdtempSync(path.join(dir,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
const report={kind,revision:process.env.NEKKO_EVIDENCE_REVISION,checks:[],errors:[],captures:[]};const sleep=ms=>new Promise(r=>setTimeout(r,ms));const H=760;
app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((r,done)=>done({cancel:!/^(file:|data:|blob:)/.test(r.url)}));session.defaultSession.setPermissionRequestHandler((w,p,d)=>d(false));session.defaultSession.setPermissionCheckHandler(()=>false);
const left=Math.min(...screen.getAllDisplays().map(d=>d.bounds.x));const win=new BrowserWindow({width:1280,height:H,useContentSize:true,show:false,focusable:false,skipTaskbar:true,x:left-5000,y:-3000,title:'Isolated plugin tools:run evidence',webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.on('focus',()=>report.errors.push('OS focus taken'));win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('console-message',e=>{if(e.level==='error')report.errors.push(e.message)});
const run=s=>win.webContents.executeJavaScript(s,true);
const stable=()=>run(`(async()=>{await document.fonts.ready;let last='',n=0;for(let i=0;i<180;i++){await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const x=JSON.stringify([document.documentElement.dataset.theme,innerWidth,innerHeight,scrollY,document.body.innerText.length,[...document.querySelectorAll('label,input,button')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})]);n=x===last?n+1:0;last=x;if(n>=6)return true}throw Error('unstable frames')})()`);
const resize=async width=>{win.setContentSize(width,H);for(let i=0;i<6;i++){await sleep(100);const v=await run("({w:innerWidth,h:innerHeight})");if(v.w===width&&v.h===H)return;const b=win.getBounds();win.setBounds({...b,width:b.width+width-v.w,height:b.height+H-v.h})}throw Error('viewport mismatch')};
const capture=async name=>{await stable();await win.capturePage(undefined,{stayHidden:true,stayAwake:true});await stable();const image=await win.capturePage(undefined,{stayHidden:true,stayAwake:true});if(image.isEmpty())throw Error('empty capture');const file=path.join(dir,name+'.png');fs.writeFileSync(file,image.toPNG());report.captures.push({file,size:image.getSize()})};
const check=async(name,s)=>{try{report.checks.push({name,passed:!!await run(s)})}catch(e){report.checks.push({name,passed:false,error:String(e)})}};
try{await win.loadFile(path.join(dir,'index.html'));win.showInactive();await sleep(800);await stable();
for(const [width,theme] of [[1280,'light'],[1280,'dark'],[480,'light']]){await resize(width);await run(`document.documentElement.dataset.theme='${theme}'`);await run("window.__sheet(false)");await sleep(300);await stable();const label=`${width}-${theme}`;
await run("window.__asks(false)");await stable();
await check(label+' folders section for the plugin with tools:run only',`document.querySelectorAll('[data-plugin-tools]').length===1&&document.querySelector('[data-plugin-tools]').innerText.includes('What Site builder may run')`);
await check(label+' two folders listed',`document.querySelectorAll('[data-plugin-folders] li').length===2`);
await check(label+' asks before every run',`document.querySelector('[data-plugin-tools]').innerText.includes('Ask before every run')`);
await check(label+' no horizontal overflow',`document.documentElement.scrollWidth<=innerWidth+1`);
await capture(`plugin-folders-${label}`);
await run("window.__asks(true)");await sleep(200);await stable();
await check(label+' the run question names the plugin and the command',`document.body.innerText.includes('Site builder wants to run a command')&&document.querySelector('[data-plugin-ask-detail]').innerText.includes('npm run build')`);
await check(label+' one more waiting',`document.body.innerText.includes('1 more waiting')`);
await capture(`plugin-ask-${label}`);
await run("window.__asks(false)");await sleep(200);await stable();
await run("window.__sheet(true)");await stable();
await check(label+' consent warns about tools from an unverified maker',`!!document.querySelector('[data-plugin-consent-tools]')&&document.body.innerText.includes("Nekko hasn't checked who made it.")`);
await capture(`consent-tools-run-${label}`);}
report.background={focused:win.isFocused(),bounds:win.getBounds()};
}catch(e){report.errors.push(String(e));try{await capture('failure-debug')}catch{}}finally{fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(kind,JSON.stringify({checks:report.checks.length,failed:report.checks.filter(x=>!x.passed),errors:report.errors,captures:report.captures.length},null,2));win.destroy();app.exit(report.errors.length||report.checks.some(c=>!c.passed)?1:0)}});
