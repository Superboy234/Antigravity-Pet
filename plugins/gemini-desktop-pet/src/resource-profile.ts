import {app,BrowserWindow} from 'electron';
import fs from 'node:fs';import path from 'node:path';
import {atomic,DATA} from './io';

export interface ResourceCounters {atlasRequests:number;stateCommits:number;hoverSamples:number;dragSamples:number;}

/** Explicit isolated QA only; no remote debugger, port, or foreign processes. */
export async function profileResources(win:BrowserWindow,setPhase:(phase:string)=>void,counters:()=>ResourceCounters,finish:()=>void){
 if(!process.env.GEMINI_PET_TEST||!process.env.GEMINI_PET_DATA)throw Error('isolated-profile-required');
 const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
 const seconds=Number(process.env.GEMINI_PET_PROFILE_SECONDS??12);
 if(!Number.isInteger(seconds)||seconds<5||seconds>120)throw Error('invalid-profile-duration');
 const processes=()=>app.getAppMetrics().map(m=>({type:m.type,cpuPercent:m.cpu.percentCPUUsage,memory:m.memory}));
 await delay(2500);
 const startup={counters:counters(),processes:processes()};
 const phases:any[]=[];
 for(const phase of ['idle','hidden','reduced','working','settings']){
  setPhase(phase);await delay(750);
  await win.webContents.executeJavaScript('window.__petProfile={frames:0,callbacks:0,intervals:[],paintMs:[],callbackMs:[]}');
  app.getAppMetrics();const samples:any[]=[],changes:string[]=[];
  const watcher=fs.watch(DATA,(_event,file)=>{if(file==='state.json')changes.push(file);});
  const start=Date.now(),before=counters();
  try{for(let n=0;n<seconds;n++){await delay(1000);samples.push({elapsedMs:Date.now()-start,processes:processes()});}}
  finally{watcher.close();}
  const renderer=await win.webContents.executeJavaScript('window.__petProfile');
  const after=counters();
  phases.push({phase,durationMs:Date.now()-start,samples,renderer,observedStateFileChangeEvents:changes.length,
   atlasRequests:after.atlasRequests-before.atlasRequests,stateCommits:after.stateCommits-before.stateCommits,
   hoverSamples:after.hoverSamples-before.hoverSamples,dragSamples:after.dragSamples-before.dragSamples});
 }
 atomic(path.join(DATA,'resource-profile.json'),{at:new Date().toISOString(),scope:'Own isolated Electron process tree; synthetic activity and no real bridge. State commits count successful application writes; fs.watch separately observes filesystem changes.',versions:process.versions,scaleFactor:require('electron').screen.getDisplayMatching(win.getBounds()).scaleFactor,seconds,startup,totals:counters(),phases});
 finish();
}
