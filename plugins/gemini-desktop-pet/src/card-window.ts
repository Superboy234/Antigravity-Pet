// The one window that shows the activity card, the notices and the context menu: where it goes, when it shows, who has focus.
import type {BrowserWindow} from 'electron';
import {cardWindowBounds,menuWindowBounds,type Point,type Rect} from './geometry';

export interface CardWindowHost {
 /** Whether the pet is on screen and nothing else takes the place of its cards. */
 allowed():boolean;
 /** What the cards are placed around, in screen coordinates. */
 pet():{anchor:Rect;workArea:Rect;controlsOnly:boolean};
 workArea(point:Point):Rect;
 glass:{hide():void;sync():void;move(win:BrowserWindow):void};
}
export class CardWindow {
 win?:BrowserWindow;
 /** The content the renderer last reported. */
 layout={visible:false,width:0,height:0,radius:32,menu:false};
 /** The card holds an input that is being typed into. */
 focusRequested=false;
 menuOpenedAt=0;
 /** Where the menu was asked for. */
 private menuPoint?:Point;
 // At fractional DPI a window reports up to a pixel more than it was given, so its size only counts as changed
 // when another one is wanted or it no longer reports what it did after the last resize.
 private size?:{asked:Rect;got:Rect};
 constructor(private readonly host:CardWindowHost){}
 get menuOpen(){return this.menuPoint!==undefined;}
 shouldShow(){
  // The menu opens elsewhere than the cards, so the window waits until its content matches the place.
  return this.layout.menu===this.menuOpen&&this.host.allowed()&&this.layout.visible&&this.layout.width>0&&this.layout.height>0;
 }
 nextBounds(){
  if(this.menuPoint)return menuWindowBounds(this.menuPoint,this.host.workArea(this.menuPoint),this.layout);
  const {anchor,workArea,controlsOnly}=this.host.pet();
  return cardWindowBounds(anchor,workArea,{width:this.layout.width,height:this.layout.height},controlsOnly);
 }
 sizeMatches(next:Rect,current:Rect){
  const same=(a:Rect,b:Rect)=>a.width===b.width&&a.height===b.height;
  if(same(next,current))return true;
  return !!this.size&&same(next,this.size.asked)&&Math.abs(current.width-this.size.got.width)<=1&&Math.abs(current.height-this.size.got.height)<=1;
 }
 sync(fastMove=false){
  const {win,host}=this;
  if(!win||win.isDestroyed())return;
  if(!this.shouldShow()){
   host.glass.hide();
   if(win.isVisible()){
    if(this.focusRequested||this.menuOpen)win.setFocusable(false);
    win.hide();
   }
   return;
  }
  const isWindows=process.platform==='win32';
  const next=this.nextBounds();
  const current=win.getBounds();
  const wasVisible=win.isVisible();
  const sized=this.sizeMatches(next,current);
  if(fastMove&&wasVisible&&sized){
   if(current.x!==next.x||current.y!==next.y)win.setPosition(next.x,next.y,false);
   host.glass.move(win);
   return;
  }
  if(current.x!==next.x||current.y!==next.y||!sized){win.setBounds(next);this.size={asked:next,got:win.getBounds()};}
  const wantsFocus=this.menuOpen||this.focusRequested;
  if(wantsFocus){
   win.setFocusable(true);
   if(isWindows)win.setSkipTaskbar(true);
   if(!wasVisible)win.show();
   if(isWindows)win.setAlwaysOnTop(true,'pop-up-menu');
   win.moveTop();
   if(!wasVisible||!win.isFocused())win.focus();
  }else{
   win.setFocusable(false);
   if(!wasVisible)win.showInactive();
   if(isWindows)win.setAlwaysOnTop(true,'pop-up-menu');
  }
  host.glass.sync();
 }
 /** Takes what the renderer reports, without moving the window yet. */
 setLayout(p:any){
  const width=Number.isFinite(p?.width)?Math.max(0,Math.min(600,Math.ceil(p.width))):0;
  const height=Number.isFinite(p?.height)?Math.max(0,Math.min(800,Math.ceil(p.height))):0;
  const radius=Number.isFinite(p?.radius)?Math.max(0,Math.min(200,Math.round(p.radius))):28;
  this.layout=p?.visible===true&&width>0&&height>0?{visible:true,width,height,radius,menu:p.menu===true}:{visible:false,width:0,height:0,radius:0,menu:false};
 }
 /** The renderer is gone, and with it the content and any input. */
 reset(){this.layout={visible:false,width:0,height:0,radius:32,menu:false};this.focusRequested=false;}
 /** Opens the menu at a point, or closes it. */
 setMenu(point:Point|undefined){
  if(this.menuOpen===!!point)return;
  this.menuPoint=point;
  // Before the window hides: losing focus then must not count as leaving the menu.
  this.menuOpenedAt=point?Date.now():0;
  // Hidden until the card reports the content that belongs to its next place.
  this.sync();
  if(!point&&!this.focusRequested&&this.win&&!this.win.isDestroyed())this.releaseFocus(this.win);
 }
 /** An input in the card starts or stops needing the keyboard. While suppressed it only takes focus once shown again. */
 requestFocus(focusable:boolean,suppressed:boolean){
  const win=this.win!;
  this.focusRequested=focusable;
  if(focusable){
   if(!suppressed&&win.isVisible()){
    win.setFocusable(true);
    if(process.platform==='win32')win.setSkipTaskbar(true);
    win.moveTop();
    win.focus();
   }
  }else if(!this.menuOpen)this.releaseFocus(win);
 }
 private releaseFocus(win:BrowserWindow){
  win.setFocusable(false);
  if(win.isFocused())win.blur();
 }
}
