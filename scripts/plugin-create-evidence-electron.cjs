// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop. (#4342)
const {app,BrowserWindow,session,screen,protocol}=require('electron');
// nekko-mod:// as main/modProtocol.ts registers it; files from the sample plugin, under the policy
// crates/nekko-plugins/src/sandbox.rs gives a plugin without the network permission.
protocol.registerSchemesAsPrivileged([{scheme:'nekko-mod',privileges:{standard:true,secure:true}}]);
const PLUGIN=process.env.NEKKO_EVIDENCE_PLUGIN;
const CSP="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'";
const MIME={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8'};const fs=require('node:fs'),path=require('node:path');
const dir=process.env.NEKKO_EVIDENCE_DIR,kind=process.env.NEKKO_EVIDENCE_KIND,profile=fs.mkdtempSync(path.join(dir,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
const report={kind,revision:process.env.NEKKO_EVIDENCE_REVISION,checks:[],errors:[],captures:[]};const sleep=ms=>new Promise(r=>setTimeout(r,ms));const H=800;
app.whenReady().then(async()=>{protocol.handle('nekko-mod',req=>{const u=new URL(req.url);const rel=decodeURIComponent(u.pathname.slice(1));if(u.hostname!=='local.panel-kit'||!/^[a-z][a-z0-9./-]*$/.test(rel)||rel.includes('..')||!fs.existsSync(path.join(PLUGIN,rel)))return new Response('Not found',{status:404});report.served=(report.served||[]).concat(rel);return new Response(fs.readFileSync(path.join(PLUGIN,rel)),{headers:{'Content-Type':MIME[rel.split('.').pop()]||'application/octet-stream','Content-Security-Policy':CSP,'X-Content-Type-Options':'nosniff'}})});
session.defaultSession.webRequest.onBeforeRequest((r,done)=>done({cancel:!/^(file:|data:|blob:|nekko-mod:)/.test(r.url)}));session.defaultSession.setPermissionRequestHandler((w,p,d)=>d(false));session.defaultSession.setPermissionCheckHandler(()=>false);
const left=Math.min(...screen.getAllDisplays().map(d=>d.bounds.x));const win=new BrowserWindow({width:1280,height:H,useContentSize:true,show:false,focusable:false,skipTaskbar:true,x:left-5000,y:-3000,title:'Isolated plugin template evidence',webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.on('focus',()=>report.errors.push('OS focus taken'));win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('console-message',e=>{if(e.level!=='error')return;/* The sample panel's fetch is meant to be refused by its policy. */if(/Content Security Policy/.test(e.message)&&/example\.com/.test(e.message)){report.expected=(report.expected||[]).concat(e.message);return}if(/ResizeObserver loop/.test(e.message))return;report.errors.push(e.message)});
const run=s=>win.webContents.executeJavaScript(s,true);
const stable=()=>run(`(async()=>{await document.fonts.ready;let last='',n=0;for(let i=0;i<180;i++){await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const x=JSON.stringify([document.documentElement.dataset.theme,innerWidth,innerHeight,scrollY,document.body.innerText.length,[...document.querySelectorAll('label,input,button')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})]);n=x===last?n+1:0;last=x;if(n>=6)return true}throw Error('unstable frames')})()`);
const resize=async width=>{win.setContentSize(width,H);for(let i=0;i<6;i++){await sleep(100);const v=await run("({w:innerWidth,h:innerHeight})");if(v.w===width&&v.h===H)return;const b=win.getBounds();win.setBounds({...b,width:b.width+width-v.w,height:b.height+H-v.h})}throw Error('viewport mismatch')};
const capture=async name=>{await stable();await win.capturePage(undefined,{stayHidden:true,stayAwake:true});await stable();const image=await win.capturePage(undefined,{stayHidden:true,stayAwake:true});if(image.isEmpty())throw Error('empty capture');const file=path.join(dir,name+'.png');fs.writeFileSync(file,image.toPNG());report.captures.push({file,size:image.getSize()})};
const check=async(name,s)=>{try{report.checks.push({name,passed:!!await run(s)})}catch(e){report.checks.push({name,passed:false,error:String(e)})}};
try{await win.loadFile(path.join(dir,'index.html'));win.showInactive();await sleep(800);await stable();
const inFrame=async(js)=>{const f=win.webContents.mainFrame.frames.find(x=>x.url.startsWith('nekko-mod://'));if(!f)throw Error('no plugin frame');return f.executeJavaScript(js)};
for(const [width,theme] of [[1280,'light'],[1280,'dark'],[900,'light']]){await resize(width);await run(`document.documentElement.dataset.theme='${theme}'`);await sleep(300);await stable();const label=`${width}-${theme}`;
await check(label+' plugin frame on the wall',`!!document.querySelector('iframe[data-mod-frame="local.panel-kit:main"][sandbox="allow-scripts"]')`);
for(let i=0;i<50;i++){try{if(await inFrame("!document.getElementById('hello').disabled"))break}catch{}await sleep(100)}
const t=await inFrame('document.body.innerText');report.frameText=report.frameText||{};report.frameText[label]=t;
report.checks.push({name:label+' nekko-bridge.js connected',passed:await inFrame("!document.getElementById('hello').disabled")&&/Connected to Nekko\.|Said hello/.test(t)});
const look=await inFrame("({theme:document.documentElement.dataset.theme,paper:getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(),bg:getComputedStyle(document.body).backgroundColor})");report.look=report.look||{};report.look[label]=look;
report.checks.push({name:label+' follows the app theme',passed:look.theme===theme&&!!look.paper});
report.checks.push({name:label+' opaque origin',passed:(await inFrame('String(self.origin)'))==='null'});
await check(label+' no horizontal overflow',`document.documentElement.scrollWidth<=innerWidth+1`);
if(label==='1280-light'){await capture(`template-panel-connected-${label}`);await inFrame("document.getElementById('hello').click()");for(let i=0;i<30;i++){if((await inFrame('document.body.innerText')).includes('Said hello'))break;await sleep(100)}
const t2=await inFrame('document.body.innerText');report.checks.push({name:'button calls ui.toast and storage through the bridge',passed:t2.includes('Said hello 1 time.')});
await check('the app showed the toast',`(window.__toasts||[]).some(t=>t.includes('Hello from your panel!'))`);}
await capture(`template-panel-${label}`);}
report.background={focused:win.isFocused(),bounds:win.getBounds()};
}catch(e){report.errors.push(String(e));try{await capture('failure-debug')}catch{}}finally{fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(kind,JSON.stringify({checks:report.checks.length,failed:report.checks.filter(x=>!x.passed),errors:report.errors,captures:report.captures.length},null,2));win.destroy();app.exit(report.errors.length||report.checks.some(c=>!c.passed)?1:0)}});
