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
const UNSAFE_JS_CHAR_MAP={'<':'\\u003C','>':'\\u003E','/':'\\u002F','\\':'\\\\','\b':'\\b','\f':'\\f','\n':'\\n','\r':'\\r','\t':'\\t','\0':'\\0','\u2028':'\\u2028','\u2029':'\\u2029'};
const escapeUnsafeChars=s=>s.replace(/[<>\/\\\b\f\n\r\t\0\u2028\u2029]/g,x=>UNSAFE_JS_CHAR_MAP[x]);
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
const pick=(id,value)=>run(`(()=>{const id=${escapeUnsafeChars(JSON.stringify(id))},value=${escapeUnsafeChars(JSON.stringify(value))};const el=document.querySelector('[data-place-select="'+id+'"]');if(!el)return false;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
const toSection=async()=>{await run("document.querySelector('[data-edit-layout]').closest('section').scrollIntoView({block:'start'})");await sleep(300);await stable();};
let curTheme='light';
for(const theme of ['light','dark']){curTheme=theme;await run(`evidence.theme('${theme}')`);
// 1. Settings › Look and layout › Edit layout, nothing moved yet.
await scene('settings',"evidence.place({});evidence.view('settings');evidence.settings('customize')");await toSection();
await check(theme+' Edit layout lists Effort and the movable panel only',`JSON.stringify([...document.querySelectorAll('[data-movable]')].map(n=>n.dataset.movable))==='["control.effort","com.example.gpu:temps"]'`);
await check(theme+' nothing to put back yet',`!document.querySelector('[data-place-reset]')`);
await capture(`edit-layout-section-${theme}`);
// 2. Move Effort to the title bar and the panel to its own place in Settings, from the section.
await pick('control.effort','titlebar.end');await pick('com.example.gpu:temps','settings.section');await sleep(300);await stable();await toSection();
await check(theme+' both moves saved as placements',`JSON.stringify(JSON.parse(localStorage.getItem('nekko.placements')))===JSON.stringify({'control.effort':'titlebar.end','com.example.gpu:temps':'settings.section'})`);
await check(theme+' Put back offered for each moved piece',`document.querySelectorAll('[data-place-reset]').length===2`);
await capture(`edit-layout-moved-${theme}`);
// 3. The chat: Effort in the title bar now, the panel no longer under the chat.
await scene('chat',"evidence.view('command')");
await check(theme+' Effort in the title bar after the move',`!!document.querySelector('#titlebar-effort-slot [data-titlebar-effort]')`);
await check(theme+' panel gone from under the chat',`!document.querySelector('[data-plugin-slot="chat.footer"]')`);
// 4. Settings › Plugins: the panel there, with its own move menu in its header; move it back from there.
await scene('plugins',"evidence.view('settings');evidence.settings('plugins')");
await check(theme+' panel in Settings with a move menu',`!!document.querySelector('[data-plugin-slot="settings.section"] [data-place-select="com.example.gpu:temps"]')`);
await run("document.querySelector('[data-plugin-slot=\"settings.section\"]').scrollIntoView({block:'center'})");await sleep(200);await stable();
await capture(`panel-header-move-menu-${theme}`);
await pick('com.example.gpu:temps','chat.footer');await sleep(300);await stable();
await check(theme+' moving from the header takes it out of Settings',`!document.querySelector('[data-plugin-slot="settings.section"]')`);
await scene('chat-back',"evidence.view('command')");
await check(theme+' panel back under the chat',`!!document.querySelector('[data-plugin-slot="chat.footer"] iframe[data-mod-frame="com.example.gpu:temps"]')`);
// 5. Put Effort back from the section.
await scene('reset',"evidence.view('settings');evidence.settings('customize')");await toSection();
await run("document.querySelector('[data-place-reset=\"control.effort\"]').click()");await sleep(300);await stable();
await check(theme+' Effort put back in the message box',`!localStorage.getItem('nekko.placements').includes('control.effort')`);
await check(theme+' no horizontal overflow',`document.documentElement.scrollWidth<=innerWidth+1`);}
report.background={focused:win.isFocused(),bounds:win.getBounds()};
}catch(e){report.errors.push(String(e));try{await capture('failure-debug')}catch{}}finally{fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(kind,JSON.stringify({checks:report.checks.length,failed:report.checks.filter(x=>!x.passed),errors:report.errors,captures:report.captures.length},null,2));win.destroy();app.exit(report.errors.length||report.checks.some(c=>!c.passed)?1:0)}});
