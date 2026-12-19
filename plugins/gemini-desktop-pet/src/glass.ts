import type {Rect} from './geometry';
export type GlassRegion=Rect & {radius?:number; panes?:Rect[]};
export type GlassPresetId='classic'|'liquid'|'codex'|'frosted';
export type GlassPresetChoice=GlassPresetId|'custom';
export interface GlassPresetSpec {
 id:GlassPresetId;
 label:string;
 transparency:number;
 sigma:number;
}
export const GLASS_PRESETS:Record<GlassPresetId,GlassPresetSpec>={
 classic:{id:'classic',label:'經典（舊版）',transparency:35,sigma:12},
 liquid:{id:'liquid',label:'清透液態',transparency:72,sigma:7},
 codex:{id:'codex',label:'極致通透',transparency:84,sigma:5},
 frosted:{id:'frosted',label:'高對比霧面',transparency:18,sigma:16},
};
export const DEFAULT_GLASS_PRESET:GlassPresetId='classic';
export const DEFAULT_GLASS_TRANSPARENCY=GLASS_PRESETS[DEFAULT_GLASS_PRESET].transparency;
export const MIN_GLASS_TRANSPARENCY=15;
export const MAX_GLASS_TRANSPARENCY=100;
export function isGlassPresetId(value:unknown):value is GlassPresetId{
 return typeof value==='string'&&Object.prototype.hasOwnProperty.call(GLASS_PRESETS,value);
}
export function clampGlassTransparency(value:unknown):number{
 const n=typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN;
 if(!Number.isFinite(n))return DEFAULT_GLASS_TRANSPARENCY;
 return Math.max(MIN_GLASS_TRANSPARENCY,Math.min(MAX_GLASS_TRANSPARENCY,Math.round(n)));
}
export function resolveGlassPreset(transparency:number):GlassPresetChoice{
 const clamped=clampGlassTransparency(transparency);
 for(const spec of Object.values(GLASS_PRESETS)){
  if(spec.transparency===clamped)return spec.id;
 }
 return 'custom';
}
export function glassBlurSigma(preset:GlassPresetChoice|undefined,transparency:number):number{
 const clamped=clampGlassTransparency(transparency);
 if(isGlassPresetId(preset)&&GLASS_PRESETS[preset].transparency===clamped){
  return GLASS_PRESETS[preset].sigma;
 }
 // Smooth piecewise-linear curve passing cleanly through frosted(18,16) -> classic(35,12) -> liquid(72,7) -> codex(84,5) -> 100(3).
 const knots:Array<[number,number]>=[[15,17],[18,16],[35,12],[72,7],[84,5],[100,3]];
 for(let i=0;i<knots.length-1;i++){
  const [t0,s0]=knots[i],[t1,s1]=knots[i+1];
  if(clamped<=t1){
   const u=(clamped-t0)/(t1-t0);
   return Math.round((s0+(s1-s0)*u)*10)/10;
  }
 }
 return 3;
}
export function glassTintAlpha(transparency:number):number{
 return Number(((100-clampGlassTransparency(transparency))/100).toFixed(3));
}
export function supportsGlass(platform:string,release:string,reduced:boolean,contrast:boolean){
 return platform==='win32'&&Number(release.split('.')[2])>=22621&&!reduced&&!contrast;
}
export function supportsDcomp(platform:string,release:string,reduced:boolean,contrast:boolean,disabled=false){
 return !disabled&&platform==='win32'&&Number(release.split('.')[2])>=22000&&!reduced&&!contrast;
}

// setShape operates on integer DIPs. Merge adjacent scanlines so the native
// region stays small. An empty array must never be applied (it resets clipping).
export function glassShape(width:number,height:number,radius:number):Rect[];
export function glassShape(regions:GlassRegion[],width:number,height:number):Rect[];
export function glassShape(first:GlassRegion[]|number,second:number,third:number):Rect[]{
 if(typeof first==='number'){
  const width=first,height=second,radius=third;
  if(![width,height,radius].every(Number.isFinite)||width<=0||height<=0)return [];
  const w=Math.floor(width),h=Math.floor(height);
  if(w<=0||h<=0)return [];
  if(radius<=0)return [{x:0,y:0,width:w,height:h}];
  return glassShape([{x:0,y:0,width:w,height:h,radius}],w,h);
 }
 const regions=first,width=second,height=third;
 const shape:Rect[]=[];
 const round=(box:Rect,radius:number,clip:Rect)=>{
  if(!box||![box.x,box.y,box.width,box.height].every(Number.isFinite))return;
  const left=Math.max(0,Math.ceil(box.x),Math.ceil(clip.x));
  const right=Math.min(width,Math.floor(box.x+box.width),Math.floor(clip.x+clip.width));
  const top=Math.max(0,Math.ceil(box.y),Math.ceil(clip.y));
  const bottom=Math.min(height,Math.floor(box.y+box.height),Math.floor(clip.y+clip.height));
  if(left>=right||top>=bottom)return;
  const maxRadius=Math.floor(Math.min(box.width,box.height)/2);
  const r=Math.max(0,Math.min(radius,maxRadius));
  if(r<=0){
   shape.push({x:left,y:top,width:right-left,height:bottom-top});
   return;
  }
  const boxRight=box.x+box.width;
  const boxBottom=box.y+box.height;
  let previous:Rect|undefined;
  for(let y=top;y<bottom;y++){
   const d=Math.min(y+.5-box.y,boxBottom-(y+.5));
   let inset=0;
   if(d<r){
    const dy=r-d;
    const dx=Math.sqrt(Math.max(0,r*r-dy*dy));
    // Subpixel center inclusion: pixel x (center x+0.5) is inside iff (r-(x+0.5))^2 + dy^2 <= r^2.
    inset=Math.max(0,Math.ceil(r-dx-.5));
   }
   const rowLeft=Math.max(left,Math.round(box.x)+inset);
   const rowRight=Math.min(right,Math.round(boxRight)-inset);
   const w=rowRight-rowLeft;
   if(w<=0)continue;
   if(previous&&previous.x===rowLeft&&previous.width===w&&previous.y+previous.height===y)previous.height++;
   else {previous={x:rowLeft,y,width:w,height:1};shape.push(previous);}
  }
 };
 for(const region of regions.filter(v=>Number.isFinite(v.radius)&&v.radius!>0).slice(0,8)){
  if(Array.isArray(region.panes))for(const pane of region.panes.slice(0,8))round(pane,region.radius!,region);
  else round(region,region.radius!,region);
 }
 return shape;
}
