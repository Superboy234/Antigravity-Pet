export interface Point {x:number;y:number}
export interface Rect extends Point {width:number;height:number}
export type NoticeSide='above'|'below';
const toolbarGap=4;
const toolbarHeight=36;
const edgeGap=4;
export const miniDraftMinHeight=28;
export const miniComposerMaxHeight=280;
export const miniComposerChromeHeight=toolbarHeight-miniDraftMinHeight;
export function petRect(width:number,height:number,size:number):Rect {
  return {x:Math.round((width-size)/2),y:Math.round((height-size)/2),width:size,height:size};
}
export function toolbarRect(pet:Rect,controlsOnly:boolean):Rect {
  const width=controlsOnly?144:120;
  return {x:pet.x+(pet.width-width)/2,y:pet.y+pet.height+toolbarGap,width,height:toolbarHeight};
}
export function scaleRect(container:Rect,normalized:Rect):Rect {
  return {x:container.x+normalized.x*container.width,y:container.y+normalized.y*container.height,
    width:normalized.width*container.width,height:normalized.height*container.height};
}
// All values are Electron screen DIPs. The transparent viewport may extend
// beyond a display; constrain the visible character or the toolbar-only grip.
export function clampOrigin(origin:Point,pet:Rect,area:Rect,controlsOnly=false,silhouette?:Rect|null):Point {
  const anchor=controlsOnly?toolbarRect(pet,true):silhouette?scaleRect(pet,silhouette):pet;
  const x=Math.ceil(area.x-anchor.x),y=Math.ceil(area.y-anchor.y);
  const right=Math.floor(area.x+area.width-anchor.x-anchor.width);
  const reserve=controlsOnly?edgeGap:0;
  const bottom=Math.floor(area.y+area.height-anchor.y-anchor.height-reserve);
  // Adding zero normalizes -0, which Electron rejects as a native coordinate.
  return {x:Math.max(x,Math.min(Math.round(origin.x),right))+0,
    y:Math.max(y,Math.min(Math.round(origin.y),bottom))+0};
}
export const activityCardHeight=52;
export function questionCardHeight(options:number,permission=false){return activityCardHeight+8+Math.ceil(options/2)*30+(permission?70:0);}
export function overlayPlacement(pet:Rect,area:Rect,viewportHeight:number,controlsOnly:boolean,wantedActivityHeight=0){
  const toolbar=toolbarRect(pet,controlsOnly);
  toolbar.x=Math.max(area.x,Math.min(toolbar.x,area.x+area.width-toolbar.width));
  const bottom=Math.min(viewportHeight,area.y+area.height);
  const anchorTop=controlsOnly?toolbar.y:pet.y;
  const top=Math.max(0,area.y),below=toolbar.y+toolbar.height+6,above=anchorTop-6;
  const belowSpace=bottom-below-edgeGap,aboveSpace=above-top-edgeGap;
  const available=Math.max(belowSpace,aboveSpace);
  const activityHeight=wantedActivityHeight<=available?wantedActivityHeight:available>=activityCardHeight?activityCardHeight:0;
  const activityBelow=belowSpace>=activityHeight;
  const activityTop=activityBelow?below:above-activityHeight;
  const noticeTop=below+(activityHeight&&activityBelow?activityHeight+6:0);
  const noticeBottom=activityHeight&&!activityBelow?activityTop-6:anchorTop-36;
  return {toolbar,activityTop,activityHeight,noticeTop,noticeBottom,viewportSpace:{
    above:noticeBottom-edgeGap,below:viewportHeight-noticeTop-edgeGap,
  },space:{
    above:noticeBottom-Math.max(0,area.y)-edgeGap,
    below:bottom-noticeTop-edgeGap,
  }};
}
export function notificationSide(placement:ReturnType<typeof overlayPlacement>,cardHeight:number,count:number,current:NoticeSide='below'):NoticeSide{
  const preferredHeight=Math.min(3,Math.max(1,count))*(cardHeight+6);
  const needed=Math.max(cardHeight,Math.min(preferredHeight,placement.viewportSpace[current]));
  const opposite=current==='below'?'above':'below';
  return placement.space[current]<needed&&placement.space[opposite]>placement.space[current]?opposite:current;
}
export class DragController {
  private start?:{cursor:Point;origin:Point}; active=false;
  arm(cursor:Point,origin:Point){this.start={cursor:{...cursor},origin:{...origin}};this.active=false;}
  move(cursor:Point,pet:Rect,area:Rect,controlsOnly=false,silhouette?:Rect|null):Point|undefined {
    if(!this.start)return;
    const dx=cursor.x-this.start.cursor.x,dy=cursor.y-this.start.cursor.y;
    if(!this.active&&Math.hypot(dx,dy)<5)return;
    this.active=true;
    return clampOrigin({x:this.start.origin.x+dx,y:this.start.origin.y+dy},pet,area,controlsOnly,silhouette);
  }
  finish(released=false){
    const moved=this.active,click=released&&!!this.start&&!moved;
    this.start=undefined;this.active=false;
    return {moved,click};
  }
  get armed(){return !!this.start;}
}
export function physicalCard(scaleFactor:number){return {width:494/scaleFactor,height:84/scaleFactor};}
export function notificationWidth(workAreaWidth:number,scaleFactor:number){
 return Math.max(1,Math.min(Math.round(physicalCard(scaleFactor).width),workAreaWidth-12));
}
export function framePlacement(c:{cellWidth:number;cellHeight:number;anchor:[number,number]},rect:[number,number,number,number],size:number){
  const scale=Math.min(size*.94/c.cellWidth,size*.94/c.cellHeight);
  return {x:size*.5-c.cellWidth*c.anchor[0]*scale,y:size*.97-c.cellHeight*c.anchor[1]*scale,width:rect[2]*scale,height:rect[3]*scale};
}
