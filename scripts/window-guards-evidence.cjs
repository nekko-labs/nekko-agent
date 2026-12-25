// Real-Electron check of what frames and sites inside an app window can't do: an offline HTML preview can't
// leave for another address, a site in the Browser pane gets no permission, a plugin's page has no peer connection.
// Bundles the app's own guards, serves everything from loopback. Hidden window. Output: .shots/window-guards.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const repo=path.resolve(__dirname,'..'),out=path.join(repo,'.shots/window-guards');
const resolve=x=>require.resolve(x,{paths:[path.join(repo,'apps/desktop'),repo]});
(async()=>{fs.mkdirSync(out,{recursive:true});
await require(resolve('esbuild')).build({stdin:{contents:"export * from './modProtocol.js';export * from './htmlPreview.js';",resolveDir:path.join(repo,'apps/desktop/src/main'),loader:'ts'},bundle:true,platform:'node',format:'cjs',conditions:['source'],alias:{'@nekko-agent/profile/html-preview':path.join(repo,'packages/profile/src/html-preview.ts')},external:['electron'],outfile:path.join(out,'guards.cjs'),logLevel:'error'});
const env={...process.env,NEKKO_EVIDENCE_DIR:out};delete env.ELECTRON_RUN_AS_NODE;
const r=cp.spawnSync(require(resolve('electron')),[...(process.getuid?.()===0?['--no-sandbox']:[]),path.join(__dirname,'window-guards-evidence-electron.cjs')],{cwd:repo,env,stdio:'inherit',timeout:120000});
if(r.error)throw r.error;process.exitCode=r.status?1:0;})().catch(e=>{console.error(e);process.exitCode=1});
