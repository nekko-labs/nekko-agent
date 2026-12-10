// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop. (#4336)
const {app,BrowserWindow,session,screen,protocol}=require('electron');
// nekko-mod:// as main/modProtocol.ts registers it; files from the sample plugin, under the policy
// crates/nekko-plugins/src/sandbox.rs gives a plugin without the network permission.
protocol.registerSchemesAsPrivileged([{scheme:'nekko-mod',privileges:{standard:true,secure:true}}]);
const PLUGIN=require('node:path').join(__dirname,'panel-slots-evidence-plugin');
const CSP="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'";
const MIME={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8'};const fs=require('node:fs'),path=require('node:path');
const dir=process.env.NEKKO_EVIDENCE_DIR,kind=process.env.NEKKO_EVIDENCE_KIND,profile=fs.mkdtempSync(path.join(dir,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
const report={kind,revision:process.env.NEKKO_EVIDENCE_REVISION,checks:[],errors:[],captures:[]};const sleep=ms=>new Promise(r=>setTimeout(r,ms));const H=820;
app.whenReady().then(async()=>{protocol.handle('nekko-mod',req=>{const u=new URL(req.url);const rel=decodeURIComponent(u.pathname.slice(1));if(u.hostname!=='com.example.gpu'||!/^[a-z.]+$/.test(rel)||!fs.existsSync(path.join(PLUGIN,rel)))return new Response('Not found',{status:404});report.served=(report.served||[]).concat(rel);return new Response(fs.readFileSync(path.join(PLUGIN,rel)),{headers:{'Content-Type':MIME[rel.split('.').pop()]||'application/octet-stream','Content-Security-Policy':CSP,'X-Content-Type-Options':'nosniff'}})});
session.defaultSession.webRequest.onBeforeRequest((r,done)=>done({cancel:!/^(file:|data:|blob:|nekko-mod:)/.test(r.url)}));session.defaultSession.setPermissionRequestHandler((w,p,d)=>d(false));session.defaultSession.setPermissionCheckHandler(()=>false);
const left=Math.min(...screen.getAllDisplays().map(d=>d.bounds.x));const win=new BrowserWindow({width:1280,height:H,useContentSize:true,show:false,focusable:false,skipTaskbar:true,x:left-5000,y:-3000,title:'Isolated panel slots evidence',webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.on('focus',()=>report.errors.push('OS focus taken'));win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('console-message',e=>{if(e.level!=='error')return;/* The sample panel's fetch is meant to be refused by its policy. */if(/Content Security Policy/.test(e.message)&&/example\.com/.test(e.message)){report.expected=(report.expected||[]).concat(e.message);return}if(/ResizeObserver loop/.test(e.message))return;/* Settings sections this fixture has no engine data for; none is a plugin slot. */if(/(GuardrailsSection|RemoteAccess|ImportBatchList|Could not render (Guardrails|Remote access|Import chats))|reading '(configured|filter)'/.test(e.message)){report.fixtureGaps=(report.fixtureGaps||[]).concat(e.message.slice(0,160));return}report.errors.push(e.message)});
const run=s=>win.webContents.executeJavaScript(s,true);
const stable=()=>run(`(async()=>{await document.fonts.ready;let last='',n=0;for(let i=0;i<180;i++){await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const x=JSON.stringify([document.documentElement.dataset.theme,innerWidth,innerHeight,scrollY,document.body.innerText.length,[...document.querySelectorAll('label,input,button')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})]);n=x===last?n+1:0;last=x;if(n>=6)return true}throw Error('unstable frames')})()`);
const resize=async width=>{win.setContentSize(width,H);for(let i=0;i<6;i++){await sleep(100);const v=await run("({w:innerWidth,h:innerHeight})");if(v.w===width&&v.h===H)return;const b=win.getBounds();win.setBounds({...b,width:b.width+width-v.w,height:b.height+H-v.h})}throw Error('viewport mismatch')};
const capture=async name=>{await stable();await win.capturePage(undefined,{stayHidden:true,stayAwake:true});await stable();const image=await win.capturePage(undefined,{stayHidden:true,stayAwake:true});if(image.isEmpty())throw Error('empty capture');const file=path.join(dir,name+'.png');fs.writeFileSync(file,image.toPNG());report.captures.push({file,size:image.getSize()})};
const check=async(name,s)=>{try{report.checks.push({name,passed:!!await run(s)})}catch(e){report.checks.push({name,passed:false,error:String(e)})}};
try{await win.loadFile(path.join(dir,'index.html'));win.showInactive();await sleep(800);await stable();
const frames=()=>win.webContents.mainFrame.frames.filter(x=>x.url.startsWith('nekko-mod://'));
const settled=async()=>{for(let i=0;i<60;i++){const fs_=frames();let done=fs_.length>0;for(const f of fs_){try{if(!await f.executeJavaScript("document.body.dataset.done==='1'"))done=false}catch{done=false}}if(done)return;await sleep(100)}};
const scene=async(name,js)=>{await run(js);await run(`document.documentElement.dataset.theme=${JSON.stringify(curTheme)}`);await sleep(400);await stable();await settled();await stable();};
const frameText=async(sel)=>{const src=await run(`document.querySelector(${JSON.stringify(sel)})?.getAttribute('src')`);const f=frames().find(x=>x.url===src);return f?f.executeJavaScript('document.body.innerText'):''};
let curTheme='light';
for(const theme of ['light','dark']){curTheme=theme;await run(`evidence.theme('${theme}')`);
// 1. The page: a panel declaring `main` joins the rail, and opens in the main area.
await scene('page',"evidence.place({});evidence.view('command');evidence.page('com.example.gpu:page')");
await check(theme+' plugin page in the rail',`!!document.querySelector('[data-plugin-page="com.example.gpu:page"]')`);
await check(theme+' plugin page fills the main area in its sandbox',`!!document.querySelector('[data-plugin-page-body] iframe[data-mod-frame="com.example.gpu:page"][sandbox="allow-scripts"]')`);
report.checks.push({name:theme+' page bridge connected',passed:(await frameText('[data-plugin-page-body] iframe')).includes('Connected')});
await capture(`plugin-page-in-rail-${theme}`);
// 2. The chat: the panel in its first place, under the chat; Effort moved to the title bar.
await scene('chat',"evidence.page(null);evidence.view('command');evidence.place({'control.effort':'titlebar.end'})");
await check(theme+' panel under the chat',`!!document.querySelector('[data-plugin-slot="chat.footer"] [data-plugin-surface="com.example.gpu:temps"] iframe')`);
await check(theme+' Effort in the title bar',`!!document.querySelector('#titlebar-effort-slot [data-titlebar-effort]')`);
report.effortRect=await run(`(()=>{const r=document.querySelector('#titlebar-effort-slot [data-titlebar-effort]').getBoundingClientRect();const t=document.querySelector('.titlebar').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bar:{w:t.width,h:t.height,right:t.right},vw:innerWidth,html:document.querySelector('#titlebar-effort-slot').innerHTML.slice(0,400)}})()`);
await check(theme+' Effort fits in the title bar',`(()=>{const r=document.querySelector('#titlebar-effort-slot [data-titlebar-effort]').getBoundingClientRect();return r.width>=20&&r.right<=innerWidth-4&&r.height<=48})()`);
report.checks.push({name:theme+' footer bridge connected',passed:(await frameText('[data-plugin-slot="chat.footer"] iframe')).includes('Connected')});
await capture(`panel-under-chat-and-effort-in-title-bar-${theme}`);
// 3. Effort back in the message box when it is not moved; the panel moved away from the chat.
await scene('chat-default',"evidence.place({'com.example.gpu:temps':'settings.section'})");
await check(theme+' Effort not in the title bar by default',`!document.querySelector('#titlebar-effort-slot [data-titlebar-effort]')`);
await check(theme+' panel gone from under the chat once moved',`!document.querySelector('[data-plugin-slot="chat.footer"]')`);
// 4. The wall: the monitor in the Monitors dock, its first slot.
await scene('wall',"evidence.view('command')");
await check(theme+' monitor in the Monitors dock',`!!document.querySelector('.monitors-dock__monitors [data-plugin-slot="dock.monitors"] iframe[data-mod-frame="com.example.gpu:load"]')`);
await run("document.querySelector('[data-plugin-slot=\"dock.monitors\"]').scrollIntoView({block:'end'})");await sleep(300);await stable();
await capture(`monitor-in-dock-${theme}`);
// 5. Settings: the panel moved to Settings › Plugins.
await scene('settings',"evidence.place({'com.example.gpu:temps':'settings.section'});evidence.view('settings');evidence.settings('plugins')");
await check(theme+' panel in Settings',`!!document.querySelector('[data-plugin-slot="settings.section"] iframe[data-mod-frame="com.example.gpu:temps"]')`);
await check(theme+' no horizontal overflow',`document.documentElement.scrollWidth<=innerWidth+1`);
await capture(`panel-in-settings-${theme}`);}
report.background={focused:win.isFocused(),bounds:win.getBounds()};
}catch(e){report.errors.push(String(e));try{await capture('failure-debug')}catch{}}finally{fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(kind,JSON.stringify({checks:report.checks.length,failed:report.checks.filter(x=>!x.passed),errors:report.errors,captures:report.captures.length},null,2));win.destroy();app.exit(report.errors.length||report.checks.some(c=>!c.passed)?1:0)}});
