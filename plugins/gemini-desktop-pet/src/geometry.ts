export interface Point {x:number;y:number}
export interface Rect extends Point {width:number;height:number}
export type NoticeSide='above'|'below';
const toolbarGap=6;
const toolbarHeight=36;
const edgeGap=4;
const displayEdgeGap=6;
export const cardWidth=330;
export const cardSafeMargin=16;
export const miniCompactHeight=40;
export const miniDraftMinHeight=28;
export const miniComposerMaxHeight=280;
export const miniComposerChromeHeight=miniCompactHeight-miniDraftMinHeight;
export function petRect(width:number,height:number,size:number):Rect {
  return {x:Math.round((width-size)/2),y:Math.round((height-size)/2),width:size,height:size};
}
export function toolbarRect(pet:Rect,controlsOnly:boolean):Rect {
  const width=controlsOnly?172:148;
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
export const activityCardHeight=56;
export function questionCardHeight(options:number,permission=false){return activityCardHeight+8+Math.ceil(options/2)*30+(permission?70:0);}
interface Placement {
  toolbar:Rect; toolbarSide:NoticeSide; visiblePet:Rect;
  activityTop:number; activityHeight:number; noticeTop:number; noticeBottom:number;
  viewportSpace:Record<NoticeSide,number>; space:Record<NoticeSide,number>;
}
export interface OverlayPlacementOptions {
  /** Full physical display bounds relative to the overlay window, allowing always-on-top controls over the taskbar. */
  displayArea?:Rect;
  /** Normalized visible character silhouette (0..1) so above/below anchors hug the real head/feet without transparent padding drift. */
  silhouette?:Rect|null;
}
export function overlayPlacement(
  pet:Rect,
  area:Rect,
  viewportHeight:number,
  controlsOnly:boolean,
  wantedActivityHeight=0,
  noticeReserve=0,
  preserveActivity=wantedActivityHeight>activityCardHeight,
  options?:OverlayPlacementOptions,
):Placement{
  const visiblePet=options?.silhouette?scaleRect(pet,options.silhouette):pet;
  const toolbar=toolbarRect(pet,controlsOnly);
  const toolbarArea=options?.displayArea??area;
  const toolbarEdge=options?.displayArea?displayEdgeGap:edgeGap;
  if(!controlsOnly){
    toolbar.x=Math.max(toolbarArea.x+toolbarEdge,Math.min(toolbar.x,toolbarArea.x+toolbarArea.width-toolbar.width-toolbarEdge));
    toolbar.y=Math.round(visiblePet.y+visiblePet.height+toolbarGap);
  }else{
    toolbar.x=Math.max(area.x,Math.min(toolbar.x,area.x+area.width-toolbar.width));
  }
  const bottom=Math.min(viewportHeight,area.y+area.height);
  const top=Math.max(0,area.y);
  const toolbarBottom=Math.min(viewportHeight,toolbarArea.y+toolbarArea.height);
  const toolbarTop=Math.max(0,toolbarArea.y);
  // Keep the always-on-top toolbar under the character's feet even over the Windows taskbar;
  // only flip above the real head when the physical display bottom has no room left.
  const flipped=!controlsOnly&&toolbar.y+toolbar.height>toolbarBottom-toolbarEdge;
  if(flipped){
    const minAboveTop=options?.displayArea?toolbarTop+toolbarEdge:top;
    toolbar.y=Math.max(minAboveTop,Math.round(visiblePet.y-toolbar.height-toolbarGap));
  }
  const toolbarSide:NoticeSide=flipped?'above':'below';
  const anchorTop=controlsOnly||flipped?toolbar.y:visiblePet.y;
  const below=(flipped?visiblePet.y+visiblePet.height:toolbar.y+toolbar.height)+6,above=anchorTop-6;
  const belowSpace=bottom-below-edgeGap,aboveSpace=above-top-edgeGap;
  const available=Math.max(belowSpace,aboveSpace);
  const activityHeight=wantedActivityHeight<=available?wantedActivityHeight:available>=activityCardHeight?activityCardHeight:0;
  const activityBelow=belowSpace>=activityHeight;
  const activityTop=activityBelow?below:above-activityHeight;
  const noticeTop=below+(activityHeight&&activityBelow?activityHeight+6:0);
  const noticeBottom=activityHeight&&!activityBelow?activityTop-6:anchorTop-(flipped?6:36);
  // Never squash permission or question cards when notifications expand.
  if(!preserveActivity&&activityHeight&&noticeReserve>0&&Math.max(noticeBottom-top,bottom-noticeTop)-edgeGap<noticeReserve){
    return overlayPlacement(pet,area,viewportHeight,controlsOnly,activityHeight>activityCardHeight?activityCardHeight:0,noticeReserve,false,options);
  }
  return {toolbar,toolbarSide,visiblePet,activityTop,activityHeight,noticeTop,noticeBottom,viewportSpace:{
    above:noticeBottom-edgeGap,below:viewportHeight-noticeTop-edgeGap,
  },space:{
    above:noticeBottom-Math.max(0,area.y)-edgeGap,
    below:bottom-noticeTop-edgeGap,
  }};
}
export function overlayRow(area:Rect,viewportWidth:number,center:number,desiredWidth:number){
  // A window can straddle the display edge even if the pet is fully visible.
  const start=Math.max(0,area.x)+6,end=Math.min(viewportWidth,area.x+area.width)-6;
  const width=Math.max(0,Math.min(desiredWidth,end-start));
  return {left:Math.max(start,Math.min(center-width/2,end-width)),width};
}
export function noticeRange(count:number,scroll:number,stride:number,height:number){
  const first=Math.floor(Math.max(0,Math.min(scroll,count*stride-height))/stride);
  return {start:Math.max(0,first-2),end:Math.min(count,first+Math.ceil(height/stride)+3)};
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
export function physicalCard(_scaleFactor=1){return {width:cardWidth,height:56};}
export function notificationWidth(workAreaWidth:number,_scaleFactor=1){
 return Math.max(1,Math.min(cardWidth,Math.round(workAreaWidth-cardSafeMargin*2)));
}
/** The transparent room the card window keeps around its content for the shadow. */
const menuInset={x:10,top:8,bottom:16};
/** Opens the menu at the pointer like a native one: down and right of it, or towards the side with room. */
export function menuWindowBounds(point:Point,workArea:Rect,card:{width:number;height:number}):Rect{
 const width=Math.ceil(card.width),height=Math.ceil(card.height),margin=8;
 const menu={width:width-menuInset.x*2,height:height-menuInset.top-menuInset.bottom};
 const fit=(at:number,size:number,start:number,length:number)=>{
  const end=start+length-margin;
  return Math.max(start+margin,Math.min(at+size<=end?at:at-size,end-size));
 };
 return {x:Math.round(fit(point.x,menu.width,workArea.x,workArea.width)-menuInset.x),
  y:Math.round(fit(point.y,menu.height,workArea.y,workArea.height)-menuInset.top),width,height};
}
export function cardWindowBounds(anchor:Rect,workArea:Rect,card:{width:number;height:number},controlsOnly=false):Rect{
 const margin=8;
 const gap=10;
 const belowArcGap=controlsOnly?gap:48;
 const maxWidth=Math.max(1,Math.floor(workArea.width-margin*2));
 const maxHeight=Math.max(1,Math.floor(workArea.height-margin*2));
 const width=Math.max(1,Math.min(Math.ceil(card.width),maxWidth));
 const height=Math.max(1,Math.min(Math.ceil(card.height),maxHeight));
 const minX=workArea.x+margin;
 const maxX=Math.max(minX,workArea.x+workArea.width-margin-width);
 const minY=workArea.y+margin;
 const maxY=Math.max(minY,workArea.y+workArea.height-margin-height);
 const centeredX=Math.max(minX,Math.min(Math.round(anchor.x+(anchor.width-width)/2),maxX));
 const aboveY=Math.round(anchor.y-gap-height);
 if(aboveY>=minY)return {x:centeredX+0,y:Math.min(aboveY,maxY)+0,width,height};
 const belowArcY=Math.round(anchor.y+anchor.height+belowArcGap);
 if(belowArcY<=maxY)return {x:centeredX+0,y:Math.max(minY,belowArcY)+0,width,height};
 const leftSpace=anchor.x-gap-minX;
 const rightSpace=workArea.x+workArea.width-margin-(anchor.x+anchor.width+gap);
 if(Math.max(leftSpace,rightSpace)>=width){
  const sideX=leftSpace>=rightSpace?Math.round(anchor.x-gap-width):Math.round(anchor.x+anchor.width+gap);
  const sideY=Math.max(minY,Math.min(Math.round(anchor.y+(anchor.height-height)/2),maxY));
  return {x:Math.max(minX,Math.min(sideX,maxX))+0,y:sideY+0,width,height};
 }
 const belowY=Math.round(anchor.y+anchor.height+gap);
 if(belowY<=maxY)return {x:centeredX+0,y:Math.max(minY,belowY)+0,width,height};
 return {x:centeredX+0,y:Math.max(minY,Math.min(aboveY,maxY))+0,width,height};
}
export function framePlacement(c:{cellWidth:number;cellHeight:number;anchor:[number,number]},rect:[number,number,number,number],size:number){
  const scale=Math.min(size*.94/c.cellWidth,size*.94/c.cellHeight);
  return {x:size*.5-c.cellWidth*c.anchor[0]*scale,y:size*.97-c.cellHeight*c.anchor[1]*scale,width:rect[2]*scale,height:rect[3]*scale};
}
