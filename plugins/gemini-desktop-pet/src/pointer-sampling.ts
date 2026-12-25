import type {Rect} from './geometry';

const NEAR_PX=240;
export const NEAR_MS=50;
export const FAR_MS=200;
/** Measured to the hit regions, not the mostly empty window. A pointer that jumps in from beyond
 * NEAR_PX is noticed within FAR_MS, at most 150 ms later than a near one; the renderer's own
 * pointer events over the shaped regions do not wait for this sampler. */
export function hoverSample(rects:Rect[],x:number,y:number){
 let distance=Infinity;
 for(const r of rects)distance=Math.min(distance,Math.hypot(Math.max(r.x-x,0,x-r.x-r.width),Math.max(r.y-y,0,y-r.y-r.height)));
 return {inside:distance===0,delay:distance<=NEAR_PX?NEAR_MS:FAR_MS};
}
export type PointerMode='off'|'hover'|'drag';
export interface PointerHost {
 /** False once the window is gone or the pet is quitting. */
 alive():boolean;
 hover():ReturnType<typeof hoverSample>;
 /** The pointer entered or left the hit regions. */
 proximity(inside:boolean):void;
 drag():void;
 dragInterval():number;
}
/** Polls the pointer only as often as the current mode needs. */
export function pointerSampler(host:PointerHost){
 let timer:NodeJS.Timeout|undefined,mode:PointerMode='off',hoverDelay=NEAR_MS,lastInside=false;
 const setProximity=(inside:boolean)=>{
  if(inside===lastInside)return;
  lastInside=inside;
  host.proximity(inside);
 };
 function sampleHover(){
  clearTimeout(timer);timer=undefined;
  if(mode!=='hover'||!host.alive())return;
  try{const {inside,delay}=host.hover();setProximity(inside);hoverDelay=delay;}
  finally{timer=setTimeout(sampleHover,hoverDelay).unref();}
 }
 return {
  get mode(){return mode;},
  setMode(next:PointerMode){
   if(next===mode){
    // The regions or the window may have moved towards a pointer that was far away.
    if(next==='hover'&&hoverDelay>NEAR_MS)sampleHover();
    return;
   }
   clearInterval(timer);timer=undefined;mode=next;
   if(next==='off'){setProximity(false);return;}
   if(next==='hover')sampleHover();
   else timer=setInterval(host.drag,host.dragInterval()).unref();
  },
  stop(){clearInterval(timer);},
 };
}
