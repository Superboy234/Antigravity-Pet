import {Character,ActionSpec} from './core';
/** Integrate playback time so changing speed never jumps to another phase. */
export class AnimationClock {
 private key='';private last?:number;private elapsed=0;
 sample(key:string,now:number,speed=1){if(key!==this.key||this.last===undefined){this.key=key;this.last=now;this.elapsed=0;return 0;}this.elapsed+=Math.max(0,now-this.last)*speed;this.last=now;return this.elapsed;}
}
export function atlasImages(c:Character){return c.apiVersion===2?c.atlases!.map(a=>a.image):[c.image];}
export function frameSource(c:Character,index:number){
 if(c.apiVersion===2){const f=c.frameSources![index];if(!f)throw Error('角色影格不存在');return f;}
 return {atlas:0,rect:c.rects?.[index]??[index%c.columns*c.cellWidth,Math.floor(index/c.columns)*c.cellHeight,c.cellWidth,c.cellHeight] as [number,number,number,number]};
}
export function referencedFrames(c:Character){return [...new Set(Object.values(c.actions).flatMap(a=>[...a.frames,...(a.blinkFrame===undefined?[]:[a.blinkFrame])]))];}
/** Resolve authored timing without manufacturing whole-image motion. */
export function animationFrameTiming(action:ActionSpec,elapsedMs:number,reduced=false){
 if(reduced)return {frame:action.frames[0],nextMs:Infinity};
 const elapsed=Math.max(0,elapsedMs),last=action.frames.length-1;
 if(action.frameDurationsMs){
  const total=action.frameDurationsMs.reduce((sum,n)=>sum+n,0);
  let offset=action.loop?elapsed%total:elapsed;
  for(let i=0;i<action.frames.length;i++){
   const duration=action.frameDurationsMs[i];
   if(!action.loop&&i===last)return {frame:action.frames[i],nextMs:Infinity};
   if(offset<duration)return {frame:action.frames[i],nextMs:duration-offset};
   offset-=duration;
  }
  return {frame:action.frames[last],nextMs:Infinity};
 }
 const tick=Math.floor(elapsed/1000*action.fps);
 if(!action.loop&&tick>=last)return {frame:action.frames[last],nextMs:Infinity};
 return {frame:action.frames[tick%action.frames.length],nextMs:(tick+1)*1000/action.fps-elapsed};
}
export function animationFrame(action:ActionSpec,elapsedMs:number,reduced=false){return animationFrameTiming(action,elapsedMs,reduced).frame;}
