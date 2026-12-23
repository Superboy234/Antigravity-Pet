import {Character,ActionSpec} from './core';
import type {Rect} from './geometry';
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
export function actionAtlases(c:Character,action:ActionSpec){return [...new Set([...action.frames,...(action.blinkFrame===undefined?[]:[action.blinkFrame])].map(i=>frameSource(c,i).atlas))];}
/** Pick what can be drawn now: hold the last frame while atlases load, use the fallback only after one failed for good. */
export function playableAction(c:Character,id:string,atlases:{image:(index:number)=>unknown;failed:(index:number)=>boolean}):{action?:ActionSpec;load:number[];substituted:boolean}{
 const fallback=c.actions[c.fallback],wanted=c.actions[id]??fallback;
 for(const action of wanted===fallback?[wanted]:[wanted,fallback]){
  const missing=actionAtlases(c,action).filter(i=>!atlases.image(i));
  if(!missing.length)return {action,load:[],substituted:action!==wanted};
  if(!missing.some(i=>atlases.failed(i)))return {load:missing,substituted:action!==wanted};
 }
 return {load:[],substituted:true};
}
/** Atlases in the order they are needed on screen, with the frames each one adds to the hit mask. */
export function maskAtlasOrder(c:Character,actionId:string){
 const frames=new Map<number,number[]>(),lead=[actionId,c.fallback].flatMap(id=>c.actions[id]?actionAtlases(c,c.actions[id]):[]);
 for(const atlas of lead)frames.set(atlas,[]);
 for(const i of referencedFrames(c)){const {atlas}=frameSource(c,i);frames.set(atlas,[...(frames.get(atlas)??[]),i]);}
 return [...frames].map(([atlas,list])=>({atlas,frames:list}));
}
export interface CharacterMask {bounds:Rect|null;rows:Rect[]}
export const maskGrid=40;
/** Union of frame alpha on a coarse grid; the result does not depend on the order frames are added. */
export class MaskBuilder {
 private union=new Uint8Array(maskGrid*maskGrid);private left=maskGrid;private top=maskGrid;private right=0;private bottom=0;
 add(pixels:ArrayLike<number>){
  for(let y=0;y<maskGrid;y++)for(let x=0;x<maskGrid;x++){
   const index=y*maskGrid+x,alpha=pixels[index*4+3];
   if(alpha>24)this.union[index]=1;
   if(alpha>0){this.left=Math.min(this.left,x);this.top=Math.min(this.top,y);this.right=Math.max(this.right,x+1);this.bottom=Math.max(this.bottom,y+1);}
  }
 }
 finish():CharacterMask{
  const g=maskGrid,{union,left,top,right,bottom}=this;
  // Keep a single silhouette across frames so the drag edge does not move with the animation.
  const bounds:Rect|null=right>left&&bottom>top?{x:left/g,y:top/g,width:(right-left)/g,height:(bottom-top)/g}:null;
  // Two-cell dilation contains the small declared breathing/sway envelope.
  const padded=union.slice();for(let y=0;y<g;y++)for(let x=0;x<g;x++)if(union[y*g+x])for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)if(x+dx>=0&&x+dx<g&&y+dy>=0&&y+dy<g)padded[(y+dy)*g+x+dx]=1;
  const rows:Rect[]=[];for(let y=0;y<g;y++){let start=-1;for(let x=0;x<=g;x++){if(x<g&&padded[y*g+x]&&start<0)start=x;if(start>=0&&(x===g||!padded[y*g+x])){rows.push({x:start/g,y:y/g,width:(x-start)/g,height:1/g});start=-1;}}}
  return {bounds,rows};
 }
}
const wholePet:Rect[]=[{x:0,y:0,width:1,height:1}];
/** Used when no mask can be measured: the window region also clips drawing, so an empty one hides the pet. */
export const unmeasuredMask:CharacterMask={bounds:null,rows:wholePet};
export function silhouetteRows(mask:(CharacterMask&{id:string})|undefined,id:string){return mask?.id===id?mask.rows:wholePet;}
/** Minimum ms between canvas paints; the 260 ms click squish follows the display instead of the 30 fps cap. */
export function paintInterval(reduced:boolean,squishing:boolean){return reduced||squishing?0:1000/30;}
/** Timer ms before the next animation frame; 0 asks for the very next frame, undefined for none. */
export function paintTimer(squishing:boolean,next:number,spent:number){return squishing?0:Number.isFinite(next)?Math.max(1,Math.ceil(next-spent)):undefined;}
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
