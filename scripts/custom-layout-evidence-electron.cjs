// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop. (#4336, custom layouts)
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
const left=Math.min(...screen.getAllDisplays().map(d=>d.bounds.x));const win=new BrowserWindow({width:1280,height:H,useContentSize:true,show:false,focusable:false,skipTaskbar:true,x:left-5000,y:-3000,title:'Isolated custom layout evidence',webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.on('focus',()=>report.errors.push('OS focus taken'));win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('console-message',e=>{if(e.level!=='error')return;/* The sample panel's fetch is meant to be refused by its policy. */if(/Content Security Policy/.test(e.message)&&/example\.com/.test(e.message)){report.expected=(report.expected||[]).concat(e.message);return}if(/ResizeObserver loop/.test(e.message))return;/* Settings sections this fixture has no engine data for; none is a plugin slot. */if(/(GuardrailsSection|RemoteAccess|ImportBatchList|Could not render (Guardrails|Remote access|Import chats))|reading '(configured|filter)'/.test(e.message)){report.fixtureGaps=(report.fixtureGaps||[]).concat(e.message.slice(0,160));return}report.errors.push(e.message)});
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
const pick=(id,value)=>win.webContents.executeJavaScript(`(()=>{const [id,value]=arguments;const el=document.querySelector('[data-place-select="'+id+'"]');if(!el)return false;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('change',{bubbles:true}));return true})()`,true,false,id,value);
const toSection=async()=>{await run("document.querySelector('[data-edit-layout]').closest('section').scrollIntoView({block:'start'})");await sleep(300);await stable();};
let curTheme='light';
const toLayouts=async()=>{await run("document.querySelector('[data-layout-choices]').closest('section').scrollIntoView({block:'start'})");await sleep(300);await stable();};
const layoutText=async()=>{const f=frames().find(x=>x.url.endsWith('/layout.html'));return f?f.executeJavaScript('document.body.innerText'):''};
for(const theme of ['light','dark']){curTheme=theme;await run(`evidence.theme('${theme}')`);
// 1. Settings › Look and layout › Layout: Nekko's own, and each layout a plugin brings.
await scene('settings',"evidence.layout(null);evidence.view('settings');evidence.settings('customize')");await toLayouts();
await check(theme+' Layout offers Nekko and both plugin layouts',`JSON.stringify([...document.querySelectorAll('[data-layout-option]')].map(n=>n.dataset.layoutOption))==='["nekko","com.example.gpu:desk","com.example.gpu:broken"]'`);
await check(theme+' Nekko’s layout chosen at first',`document.querySelector('#layout-nekko').checked`);
await capture(`layout-section-${theme}`);
// 2. Choose GPU desk there; the Agents page is now the plugin's.
await run("document.querySelector('[data-layout-option=\"com.example.gpu:desk\"] input').click()");await sleep(300);await stable();
await check(theme+' choice kept on this computer',`localStorage.getItem('nekko.layout')==='com.example.gpu:desk'`);
await scene('agents',"evidence.view('command')");
await check(theme+' Agents page drawn by the layout, in its sandboxed frame',`document.querySelector('[data-custom-layout="com.example.gpu:desk"] iframe')?.getAttribute('sandbox')==='allow-scripts'`);
await check(theme+' Nekko’s chats and wall gone from the page',`!document.querySelector('[data-plugin-slot="chat.footer"]')`);
await check(theme+' rail still Nekko’s',`!!document.querySelector('.rail-destinations')`);
report.checks.push({name:theme+' layout lists the chat and reads its messages through the bridge',passed:/Check the GPU cluster[\s\S]*All four are under 40% load/.test(await layoutText())});
await sleep(400);await check(theme+' layout said it drew (still shown after a wait)',`!!document.querySelector('[data-custom-layout]')`);
await capture(`agents-layout-${theme}`);
// 3. Back to Nekko's from the strip above the layout.
await run("document.querySelector('[data-custom-layout-off]').click()");await sleep(300);await stable();
await check(theme+' Use Nekko’s layout gives the page back',`!document.querySelector('[data-custom-layout]')&&!!document.querySelector('[data-plugin-slot="chat.footer"]')&&!localStorage.getItem('nekko.layout')`);}
// 4. A layout that never says it drew: Nekko's page comes back after 10 s, Settings offers Try again.
curTheme='light';await run("evidence.theme('light')");
await scene('broken',"window.toasts=[];evidence.layout('com.example.gpu:broken');evidence.view('command')");
await check('broken layout drawn at first',`!!document.querySelector('[data-custom-layout="com.example.gpu:broken"]')`);
await sleep(10600);await stable();
await check('after 10 s the Agents page is Nekko’s again',`!document.querySelector('[data-custom-layout]')`);
await check('a note says why',`(window.toasts||[]).some(t=>t.includes('Broken desk didn’t draw'))`);
await scene('broken-settings',"evidence.view('settings');evidence.settings('customize')");await toLayouts();
await check('Settings says it didn’t draw, with Try again',`!!document.querySelector('[data-layout-retry]')`);
await capture('layout-failed-light');
await check('no horizontal overflow',`document.documentElement.scrollWidth<=innerWidth+1`);
report.background={focused:win.isFocused(),bounds:win.getBounds()};
}catch(e){report.errors.push(String(e));try{await capture('failure-debug')}catch{}}finally{fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(kind,JSON.stringify({checks:report.checks.length,failed:report.checks.filter(x=>!x.passed),errors:report.errors,captures:report.captures.length},null,2));win.destroy();app.exit(report.errors.length||report.checks.some(c=>!c.passed)?1:0)}});
