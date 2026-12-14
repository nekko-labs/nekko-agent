// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop.
const {app,BrowserWindow,session,screen}=require('electron');const fs=require('node:fs'),path=require('node:path');
const dir=process.env.NEKKO_EVIDENCE_DIR,kind=process.env.NEKKO_EVIDENCE_KIND,profile=fs.mkdtempSync(path.join(dir,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
const report={kind,revision:process.env.NEKKO_EVIDENCE_REVISION,checks:[],errors:[],captures:[]};const sleep=ms=>new Promise(r=>setTimeout(r,ms));const H=760;
const charMap={'<':'\\u003C','>':'\\u003E','/':'\\u002F','\u2028':'\\u2028','\u2029':'\\u2029'};
const escapeUnsafeChars=str=>str.replace(/[<>\/\u2028\u2029]/g,x=>charMap[x]);
const jsLiteral=v=>escapeUnsafeChars(JSON.stringify(v));
app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((r,done)=>done({cancel:!/^(file:|data:|blob:)/.test(r.url)}));session.defaultSession.setPermissionRequestHandler((w,p,d)=>d(false));session.defaultSession.setPermissionCheckHandler(()=>false);
const left=Math.min(...screen.getAllDisplays().map(d=>d.bounds.x));const win=new BrowserWindow({width:1280,height:H,useContentSize:true,show:false,focusable:false,skipTaskbar:true,x:left-5000,y:-3000,title:'Isolated plugins settings evidence',webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.on('focus',()=>report.errors.push('OS focus taken'));win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('console-message',e=>{if(e.level==='error')report.errors.push(e.message)});
const run=s=>win.webContents.executeJavaScript(s,true);
const stable=()=>run(`(async()=>{await document.fonts.ready;let last='',n=0;for(let i=0;i<180;i++){await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const x=JSON.stringify([document.documentElement.dataset.theme,innerWidth,innerHeight,scrollY,[...document.querySelectorAll('label,input,button')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})]);n=x===last?n+1:0;last=x;if(n>=6)return true}throw Error('unstable frames')})()`);
const resize=async width=>{win.setContentSize(width,H);for(let i=0;i<6;i++){await sleep(100);const v=await run("({w:innerWidth,h:innerHeight})");if(v.w===width&&v.h===H)return;const b=win.getBounds();win.setBounds({...b,width:b.width+width-v.w,height:b.height+H-v.h})}throw Error('viewport mismatch')};
const capture=async name=>{await stable();await win.capturePage(undefined,{stayHidden:true,stayAwake:true});await stable();const image=await win.capturePage(undefined,{stayHidden:true,stayAwake:true});if(image.isEmpty())throw Error('empty capture');const file=path.join(dir,name+'.png');fs.writeFileSync(file,image.toPNG());report.captures.push({file,size:image.getSize()})};
const check=async(name,s)=>{try{report.checks.push({name,passed:!!await run(s)})}catch(e){report.checks.push({name,passed:false,error:String(e)})}};
try{await win.loadFile(path.join(dir,'index.html'));win.showInactive();await sleep(800);await stable();
const after=kind==='after';
// A fresh page for each state: the fixture answers as nekkod would, then the page is driven through the DOM like a person.
const fresh=async(mode='ok')=>{await run(`window.__mode('${mode}')`);await sleep(500);await stable()};
const click=sel=>run(`document.querySelector(${jsLiteral(sel)}).click()`);
const tab=name=>run(`[...document.querySelectorAll('[role=tab]')].find(b=>b.textContent.startsWith(${jsLiteral(name)})).click()`);
const type2=(sel,text)=>run(`(()=>{const i=document.querySelector(${jsLiteral(sel)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${jsLiteral(text)});i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
const type=text=>run(`(()=>{const i=document.querySelector('[data-plugins-search]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${jsLiteral(text)});i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
for(const width of [1280,480])for(const theme of ['light','dark']){await resize(width);await run(`window.__theme('${theme}')`);await run("window.__sheet(null)");await fresh();const label=`${width}-${theme}`;
if(after){
await check(label+' featured and newly added',`[...document.querySelectorAll('h3')].map(h=>h.textContent).join()==='Featured,Newly added'`);
await check(label+' four featured, one per category',`document.querySelectorAll('[data-plugin-grid]')[0].children.length===4`);
await check(label+' pictures load',`document.querySelectorAll('[data-plugin-preview=picture]').length>=5`);
await check(label+' Style says Install, Mod says Review & install',`(()=>{const t=id=>document.querySelector('[data-catalog-plugin="'+id+'"] [data-catalog-add]').textContent;return t('nekko.ide')==='Install'&&t('nekko.getsu')==='Review & install'})()`);
await check(label+' installed shows a check, no button',`!!document.querySelector('[data-catalog-plugin="nekko.deep-sea"] [data-catalog-installed]')`);
await check(label+' no install counts',`!/installs|downloads/i.test(document.body.innerText)`);
await check(label+' no cards or borders',`[...document.querySelectorAll('[data-plugins-browse] *')].every(e=>{const s=getComputedStyle(e);return s.borderTopWidth==='0px'||e.tagName==='INPUT'})`);
await check(label+' no horizontal overflow',`document.documentElement.scrollWidth<=innerWidth+1`);}
await capture(`plugins-all-${label}`);
if(after){
await click('[data-plugin-category=themes]');await type('dark');await sleep(300);await stable();
await check(label+' a category and a search make one list of three',`document.querySelector('[data-plugin-grid]').children.length===3&&!/Featured|Newly added/.test(document.body.innerText)`);
await capture(`plugins-themes-search-${label}`);
await fresh();await tab('Installed');await sleep(400);await stable();
await check(label+' four installed rows',`document.querySelectorAll('[data-plugins-list] [data-plugin]').length===4`);
await check(label+' a Git plugin shows its address, branch and short commit',`document.querySelector('[data-plugin="com.example.git-bar"] [data-plugin-source]').textContent==='github.com/davide/git-bar @ main · a1b2c3d'`);
await check(label+' an update is offered',`/0\\.5\\.0 available/.test(document.querySelector('[data-plugin="nekko.review-kit"]').innerText)&&document.querySelector('[data-plugin="nekko.review-kit"]').closest('[data-quiet-row]').querySelector('[data-catalog-add]').textContent==='Update'`);
await check(label+' Full access word in danger',`getComputedStyle(document.querySelector('[data-level=full] span:last-child')).color!==getComputedStyle(document.querySelector('[data-level=mod] span:last-child')).color`);
await capture(`plugins-installed-${label}`);
await fresh();await click('[data-tile-open]');await sleep(500);await stable();
await check(label+' a plugin page opens',`!!document.querySelector('[data-plugin-page="nekko.ide"]')&&!document.querySelector('[data-plugins-browse]')`);
await check(label+' name, one primary, adds and info',`(()=>{const p=document.querySelector('[data-plugin-page]');return p.querySelectorAll('.btn-primary').length===1&&/Adds to Nekko/.test(p.innerText)&&/IDE Dark/.test(p.innerText)&&/Licence/.test(p.innerText)&&/abcdef|a1b2c3d/.test(p.innerText)})()`);
await check(label+' pictures to switch between',`document.querySelectorAll('[data-plugin-picture]').length===2&&document.querySelectorAll('[data-plugin-preview=picture]').length>=3`);
await check(label+' no install counts, no cards',`!/installs|downloads/i.test(document.body.innerText)&&[...document.querySelectorAll('[data-plugin-page] *')].every(e=>getComputedStyle(e).borderTopWidth==='0px')`);
await capture(`plugins-page-ide-${label}`);
await click('[data-plugin-picture="1"]');await sleep(300);await stable();await check(label+' the second picture can be picked',`document.querySelector('[data-plugin-picture="1"]').getAttribute('aria-pressed')==='true'`);
await click('[data-plugin-back]');await sleep(300);await stable();await check(label+' back to the browse page',`!!document.querySelector('[data-plugins-browse]')`);
await fresh();await tab('Installed');await sleep(300);await click('[data-plugin="nekko.review-kit"]');await sleep(500);await stable();
await check(label+' installed page offers Update and Remove',`document.querySelector('[data-plugin-page] .btn-primary').textContent==='Update'&&!!document.querySelector('[data-plugin-page-remove]')`);
await capture(`plugins-page-review-kit-${label}`);
await click('[data-plugin-back]');await sleep(300);await tab('Installed');await sleep(300);await click('[data-plugin="com.example.status-bar"]');await sleep(500);await stable();
await check(label+' a plugin from a file has a page too',`/Added from a file or folder/.test(document.body.innerText)&&/panel: Status bar/.test(document.body.innerText)`);
await capture(`plugins-page-file-${label}`);
}
if(after){
// Add plugin (#4828): the menu, the Git sheet, its error in plain words, then the consent sheet that names the source.
await fresh();await click('[data-add-plugin]');await sleep(500);await stable();
await check(label+' Add plugin is the one primary and opens three ways in',`document.querySelector('[data-add-plugin]').classList.contains('btn-primary')&&[...document.querySelectorAll('[data-add-plugin-menu] [role=menuitem]')].map(e=>e.dataset.addKind).join()==='folder,git,file'&&!/Install from file/.test(document.body.innerText)`);
await check(label+' the first item has focus and the menu has no card or border',`document.activeElement.dataset.addKind==='folder'&&getComputedStyle(document.querySelector('[data-add-plugin-menu]')).borderTopWidth==='0px'`);
await capture(`plugins-add-menu-${label}`);
await click('[data-add-kind=git]');await sleep(500);await stable();
await check(label+' the Git sheet has the address, branch or tag, the catalog line and Cancel and Continue',`(()=>{const f=document.querySelector('[data-plugin-git]');return !!f.querySelector('[data-plugin-git-url]')&&!!f.querySelector('[data-plugin-git-ref]')&&/Not from Nekko's catalog/.test(f.innerText)&&f.querySelector('[data-plugin-git-continue]').disabled===true&&/Cancel/.test(f.innerText)})()`);
await type2('[data-plugin-git-url]','https://github.com/davide/status-bar');await type2('[data-plugin-git-ref]','main');await stable();
await capture(`plugins-git-sheet-${label}`);
await run('window.__gitFail(true)');await click('[data-plugin-git-continue]');await sleep(500);await stable();
await check(label+' an engine error shows in plain words in the sheet',`/^that repository has no nekko\\.json/.test(document.querySelector('[data-plugin-git-error]').textContent)`);
await capture(`plugins-git-sheet-error-${label}`);
await run('window.__gitFail(false)');await click('[data-plugin-git-continue]');await sleep(500);await stable();
await check(label+' the consent sheet names the Git source and says not from the catalog',`/Not from Nekko's catalog/.test(document.querySelector('[data-from-git]').innerText)&&/github\\.com\\/davide\\/status-bar @ main · a1b2c3d/.test(document.querySelector('[data-from-git]').innerText)`);
await capture(`plugins-git-consent-${label}`);
await click('[data-plugin-consent] button');await sleep(300);await stable();
}
for(const s of ['style','mod','full','update']){await run(`window.__sheet('${s}')`);await stable();
if(s==='full'){if(after){await check(label+' install waits for trust',`document.querySelector('[data-plugin-install]').disabled===true`);}await capture(`plugins-consent-full-${label}`);await run(`document.querySelector('[data-plugin-trust]').click()`);await stable();if(after)await check(label+' trust enables install',`document.querySelector('[data-plugin-install]').disabled===false`);await capture(`plugins-consent-full-trusted-${label}`);}
else await capture(`plugins-consent-${s}-${label}`);
await run("window.__sheet(null)");await stable();}}
await resize(1280);for(const theme of ['light','dark']){await run(`window.__theme('${theme}')`);
await fresh('offline');if(after)await check(theme+' offline line',`!!document.querySelector('[data-catalog-offline]')`);await capture(`plugins-offline-1280-${theme}`);}
await run(`window.__theme('light')`);await run('window.__empty()');await sleep(500);await stable();
if(after)await check('empty line',`!!document.querySelector('[data-catalog-empty]')`);await capture('plugins-empty-1280-light');
report.background={focused:win.isFocused(),bounds:win.getBounds()};
}catch(e){report.errors.push(String(e));try{await capture('failure-debug')}catch{}}finally{fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(kind,JSON.stringify({checks:report.checks.length,failed:report.checks.filter(x=>!x.passed),errors:report.errors,captures:report.captures.length},null,2));win.destroy();app.exit(report.errors.length||report.checks.some(c=>!c.passed)?1:0)}});
