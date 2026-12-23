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
