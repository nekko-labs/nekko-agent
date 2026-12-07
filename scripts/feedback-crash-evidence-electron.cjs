// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop.
const {app,BrowserWindow,session,screen}=require('electron');const fs=require('node:fs'),path=require('node:path');
const dir=process.env.NEKKO_EVIDENCE_DIR,kind=process.env.NEKKO_EVIDENCE_KIND,profile=fs.mkdtempSync(path.join(dir,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
const report={kind,revision:process.env.NEKKO_EVIDENCE_REVISION,checks:[],errors:[],captures:[]};const sleep=ms=>new Promise(r=>setTimeout(r,ms));const W=1100,H=1000;
app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((r,done)=>done({cancel:!/^(file:|data:|blob:)/.test(r.url)}));session.defaultSession.setPermissionRequestHandler((w,p,d)=>d(false));session.defaultSession.setPermissionCheckHandler(()=>false);
const left=Math.min(...screen.getAllDisplays().map(d=>d.bounds.x));const win=new BrowserWindow({width:W,height:H,useContentSize:true,show:false,focusable:false,skipTaskbar:true,x:left-5000,y:-3000,title:'Isolated feedback evidence',webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.on('focus',()=>report.errors.push('OS focus taken'));win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('console-message',e=>{if(e.level==='error')report.errors.push(e.message)});
const run=s=>win.webContents.executeJavaScript(s,true);
const stable=()=>run(`(async()=>{await document.fonts.ready;let last='',n=0;for(let i=0;i<180;i++){await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const x=JSON.stringify([innerWidth,innerHeight,[...document.querySelectorAll('label,input,button,textarea')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})]);n=x===last?n+1:0;last=x;if(n>=6)return true}throw Error('unstable frames')})()`);
const capture=async(name,rect)=>{await stable();const image=await win.capturePage(rect,{stayHidden:true,stayAwake:true});if(image.isEmpty())throw Error('empty capture');const file=path.join(dir,name+'.png');fs.writeFileSync(file,image.toPNG());report.captures.push({file,size:image.getSize()})};
const check=async(name,s)=>{try{report.checks.push({name,passed:!!await run(s)})}catch(e){report.checks.push({name,passed:false,error:String(e)})}};
// The sheet itself, a little margin around it.
const sheetRect=async()=>{const r=await run(`(()=>{const b=document.querySelector('[data-testid=feedback-sheet]').parentElement.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height}})()`);const m=16;return {x:Math.max(0,Math.floor(r.x-m)),y:Math.max(0,Math.floor(r.y-m)),width:Math.ceil(r.w+2*m),height:Math.min(H,Math.ceil(r.h+2*m))}};
try{await win.loadFile(path.join(dir,'index.html'));win.showInactive();await sleep(800);await stable();
await check('description filled in',kind==='after'?`document.querySelector('[data-testid=feedback-text]').value.startsWith('What went wrong')`:`document.querySelector('[data-testid=feedback-text]').value===''`);
await check('ready hint',kind==='after'?`!!document.querySelector('[data-testid=feedback-ready]')`:`!document.querySelector('[data-testid=feedback-ready]')`);
await check('no horizontal overflow',`document.documentElement.scrollWidth<=innerWidth+1`);
// Scroll the form so the footer and the fields share the frame.
await sleep(2200);await capture(`feedback-crash-${kind}`,await sheetRect());
if(kind==='after'){
  // The motion: remount (reload) and grab frames from the footer while the hint arrives and nudges.
  await win.loadFile(path.join(dir,'index.html'));
  await run(`new Promise(r=>{const t=()=>document.querySelector('[data-testid=feedback-send]')?r():requestAnimationFrame(t);t()})`);
  await run(`document.querySelector('[data-testid=feedback-ready]')?.getAnimations({subtree:true}).forEach(a=>{a.cancel();a.play()})`);
  const r=await run(`(()=>{const a=document.querySelector('[data-testid=feedback-send]').closest('.border-t').getBoundingClientRect();return {x:a.x,y:a.y,w:a.width,h:a.height}})()`);
  const rect={x:Math.floor(r.x),y:Math.floor(r.y),width:Math.ceil(r.w),height:Math.ceil(r.h)};
  const frames=[];const start=Date.now();
  while(Date.now()-start<2400){const t=Date.now()-start;const image=await win.capturePage(rect,{stayHidden:true,stayAwake:true});frames.push({t,png:image.toPNG()});await sleep(15)}
  const fdir=path.join(dir,'frames');fs.rmSync(fdir,{recursive:true,force:true});fs.mkdirSync(fdir);frames.forEach((f,i)=>fs.writeFileSync(path.join(fdir,`${String(i).padStart(3,'0')}-${f.t}.png`),f.png));
  report.frames=frames.length;
  const done=await run(`document.querySelector('.feedback-ready-arrow').getAnimations().every(a=>a.playState==='finished')`);
  report.checks.push({name:'arrow nudges stop after three',passed:done});
}
report.background={focused:win.isFocused(),bounds:win.getBounds()};
}catch(e){report.errors.push(String(e));try{await capture('failure-debug')}catch{}}finally{fs.writeFileSync(path.join(dir,'status.json'),JSON.stringify(report,null,2));console.log(kind,JSON.stringify({checks:report.checks,errors:report.errors,captures:report.captures.length,frames:report.frames},null,2));win.destroy();app.exit(report.errors.length||report.checks.some(c=>!c.passed)?1:0)}});
