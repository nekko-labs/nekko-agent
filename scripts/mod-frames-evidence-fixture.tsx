import './mod-frames-evidence-shell';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../apps/desktop/src/renderer/store';
import { putCachedSession } from '../apps/desktop/src/renderer/sessionCache';
import { CommandCenterView } from '../apps/desktop/src/renderer/views/CommandCenterView';
import { DEFAULT_WALL_STATE } from '../apps/desktop/src/renderer/commandWall';
import { summarizeSession } from '@nekko-agent/shared';
import { runningSessionIds } from '../apps/desktop/src/renderer/liveRuns';
import '../apps/desktop/src/renderer/styles.css';

// Mod frames (#4333): a plugin's panel on the Agents wall, loaded from
// nekko-mod:// in its sandbox and talking to the app over the bridge. No engine:
// the bridge calls below answer as nekkod would.
const provider = { id:'fixture',kind:'openai',enabled:true,label:'Fixture provider' };
const models = [{id:'fixture-model',providerId:'fixture',name:'Fixture model',contextWindow:128000}];
const parent:any = {id:'parent',title:'Check the GPU cluster',createdAt:1,updatedAt:1,providerId:'fixture',modelId:'fixture-model',mode:'agent',chatType:'multimodal',messages:[{id:'u',role:'user',content:'How busy are the GPUs?',createdAt:1},{id:'a',role:'assistant',content:'All four are under 40% load.',createdAt:2}],attachments:[],queue:[]};
const records=[parent];
const listeners=new Set<any>();
const gpuPanel={id:'com.example.gpu:wall',kind:'panel',label:'GPU wall',slots:['board.pane'],platforms:['desktop'],entry:'panel.html',from:{plugin:'com.example.gpu',name:'GPU kit',version:'1.0.0',level:'mod',verified:false}};
const bridge:any={pluginSurfaces:async()=>({items:[gpuPanel],slots:[],problems:[],safeMode:false}),listPlugins:async()=>[{id:'com.example.gpu',name:'GPU kit',version:'1.0.0',level:'mod',enabled:true,permissions:['chats:read','hardware:read']}],getSystemStats:async()=>({cpuPct:23,cpuCores:10,memUsedMB:12288,memTotalMB:32768}),listSessionSummaries:async()=>records.map(summarizeSession),getSession:async(id:string)=>records.find(s=>s.id===id),listModels:async()=>models,listTerminals:async()=>[],pendingInput:async()=>({}),runningSessions:async()=>runningSessionIds(),onAgentEvent:(fn:any)=>{listeners.add(fn);return()=>listeners.delete(fn)},listTasks:async()=>[],listShells:async()=>[],listChanges:async()=>[],listFiles:async()=>[],listTools:async()=>[],getMcpStatus:async()=>[],listSkills:async()=>[],previewContext:async()=>({items:[],totalTokens:0,budget:128000}),getGitStatus:async()=>({repo:false}),getUsageSummary:async()=>null,updateSettings:async(p:any)=>({...useStore.getState().settings,...p})};
Object.assign(window,{nekko:new Proxy(bridge,{get(t,k:string){if(k in t)return t[k];if(k.startsWith('list'))return()=>Promise.resolve([]);if(k.startsWith('on'))return()=>()=>{};return()=>Promise.resolve(null)}})});
localStorage.clear();
const root = { id:'split_1', dir:'row', children:[{id:'pane_1',kind:'chat',refId:'parent'},{id:'pane_2',kind:'com.example.gpu:wall',refId:''}], sizes:[0.5,0.5] };
useStore.setState({view:'command',providers:[provider],models,activeProviderId:'fixture',sessions:records.map(summarizeSession),terminals:[],workspaces:[],activeSessionId:null,activeWorkspaceId:null,settings:{providers:[provider],workspaceFolders:[],workspaces:[],theme:'light',experimental:{},agent:{},ui:{},commandWall:{...DEFAULT_WALL_STATE,root,layout:{...DEFAULT_WALL_STATE.layout,mode:'grid'},zones:true,activeZone:'pane_1',autoAdd:false,watermark:Date.now(),dock:{...DEFAULT_WALL_STATE.dock,show:true,simpleShow:true},agentPanel:{show:false,orientation:'vertical'}}},pluginSurfaces:[{id:'com.example.gpu:wall',kind:'panel',label:'GPU wall',slots:['board.pane'],platforms:['desktop'],entry:'panel.html',from:{plugin:'com.example.gpu',name:'GPU kit',version:'1.0.0',level:'mod',verified:false}}],pluginGrants:{'com.example.gpu':['chats:read','hardware:read']},activeSkillsBySession:{},prsBySession:{},installedSkillDefs:[],contextPanelOpen:false,pushToast:()=>{}} as any);
records.forEach(putCachedSession);
function Fixture(){const[route,setRoute]=useState('wall');Object.assign(window,{evidence:{route:setRoute}});return <main data-evidence-route={route} style={{height:'100vh',width:'100vw',display:'flex',flexDirection:'column'}} className="bg-paper">{route==='wall'?<div style={{flex:1,minHeight:0,display:'flex',flexDirection:'column'}}><CommandCenterView/></div>:null}</main>}
createRoot(document.getElementById('root')!).render(<Fixture/>);
