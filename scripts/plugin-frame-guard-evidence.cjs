// Real-Electron check for #4337: a plugin frame can't navigate off its own plugin's files.
// Bundles main/modProtocol.ts's guard, loads sandboxed frames from a local nekko-mod:// and
// watches where they end up. Hidden off-screen window, network blocked. Output: .shots/plugin-frame-guard.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const repo=path.resolve(__dirname,'..'),out=path.join(repo,'.shots/plugin-frame-guard');
const resolve=x=>require.resolve(x,{paths:[path.join(repo,'apps/desktop'),repo]});
(async()=>{fs.mkdirSync(out,{recursive:true});
await require(resolve('esbuild')).build({entryPoints:[path.join(repo,'apps/desktop/src/main/modProtocol.ts')],bundle:true,platform:'node',format:'cjs',external:['electron'],outfile:path.join(out,'guard.cjs'),logLevel:'error'});
const env={...process.env,NEKKO_EVIDENCE_DIR:out};delete env.ELECTRON_RUN_AS_NODE;
const r=cp.spawnSync(require(resolve('electron')),[path.join(__dirname,'plugin-frame-guard-evidence-electron.cjs')],{cwd:repo,env,stdio:'inherit',timeout:120000});
if(r.error)throw r.error;process.exitCode=r.status?1:0;})().catch(e=>{console.error(e);process.exitCode=1});
