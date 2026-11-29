import type {BrowserWindow,Rectangle} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {atomic,DATA} from './io';

/** Capture only this isolated Electron renderer's character viewport. */
export async function recordCharacterWindow(win:BrowserWindow,petRect:()=>Rectangle,startAction:(id:string)=>void){
 if(!process.env.GEMINI_PET_TEST||!process.env.GEMINI_PET_DATA)throw Error('isolated-window-review-required');
 const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
 const output=path.join(DATA,'character-window-frames');
 fs.mkdirSync(output);
 const readFrame=()=>win.webContents.executeJavaScript('window.__petWindowReview') as Promise<{action:string;frame:number}|undefined>;
 const deadline=performance.now()+10000;
 while(!(await readFrame())){
  if(performance.now()>=deadline)throw Error('character-renderer-not-ready');
  await delay(100);
 }
 const clips=[];
 for(const id of ['look','stretch','wave','celebrate']){
  const samples=[];
  const start=performance.now();
  let invokedAt:number|undefined;
  for(let i=0;i<37;i++){
   const next=start+i*85;
   if(next>performance.now())await delay(next-performance.now());
   if(invokedAt===undefined&&performance.now()-start>=340){
    startAction(id);
    invokedAt=performance.now()-start;
   }
   const state=await readFrame();
   const image=await win.webContents.capturePage(petRect());
   const name=`${id}-${String(i).padStart(2,'0')}.png`;
   if(image.isEmpty())throw Error('empty-character-capture');
   fs.writeFileSync(path.join(output,name),image.toPNG());
   samples.push({atMs:Math.round(performance.now()-start),action:state?.action,frame:state?.frame,name,size:image.getSize()});
  }
  const phases=samples.map(sample=>sample.action);
  const first=phases.indexOf(id),last=phases.lastIndexOf(id);
  const passed=first>0&&phases.slice(0,first).every(action=>action==='idle')&&last<phases.length-1&&phases.slice(first,last+1).every(action=>action===id)&&phases.slice(last+1).every(action=>action==='idle');
  clips.push({id,invokedAt,samples,firstActionMs:samples[first]?.atMs,returnedIdleMs:samples[last+1]?.atMs,passed});
 }
 const passed=clips.every(clip=>clip.passed);
 atomic(path.join(DATA,'character-window-review.json'),{at:new Date().toISOString(),scope:'Own visible Electron BrowserWindow, crop restricted to character viewport. Cosmetic fixture actions.',passed,clips});
 if(!passed)throw Error('character-transition-not-observed');
}
