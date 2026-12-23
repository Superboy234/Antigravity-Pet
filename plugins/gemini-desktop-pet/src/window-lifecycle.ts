import {pause} from './io';

/** A relaunch overlaps the old instance while that one is still quitting. This blocks on purpose: once Electron is ready,
 * Chromium would open the profile the old instance still owns. */
export function acquireInstanceLock(request:()=>boolean,{waitMs=0,stepMs=250,hostGone=():boolean=>false,sleep=pause,now=()=>performance.now()}={}){
 const deadline=now()+waitMs;
 for(;;){
  if(request())return true;
  if(hostGone()||now()>=deadline)return false;
  sleep(stepMs);
 }
}

/** Records a renderer crash and returns the wait before its reload. A quick repeat waits; the sixth in ten minutes gives up. */
export function crashReloadDelay(crashes:number[],now=Date.now()):number|undefined{
 const previous=crashes.at(-1);
 while(crashes.length&&now-crashes[0]>600000)crashes.shift();
 crashes.push(now);
 return crashes.length>5?undefined:previous!==undefined&&now-previous<10000?10000:0;
}
