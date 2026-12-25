import {type BrowserWindow,screen} from 'electron';
import {spawn,type ChildProcess,type SpawnOptions} from 'node:child_process';
import fs from 'node:fs';
import {DEFAULT_GLASS_PRESET,GLASS_PRESETS} from './glass';

export interface GlassRectInput {
 id:string;
 x:number;
 y:number;
 width:number;
 height:number;
 radius:number;
}

interface CachedRectCmd {
 ownerHwnd:string;
 physX:number;
 physY:number;
 physW:number;
 physH:number;
 physR:number;
 sigma:number;
 scaleStr:string;
}

function hwndToString(win:BrowserWindow):string{
 try{
  const buf=win.getNativeWindowHandle();
  if(buf.length>=8)return buf.readBigUInt64LE(0).toString();
  if(buf.length>=4)return String(buf.readUInt32LE(0));
 }catch{}
 return '0';
}

function sanitizeId(raw:unknown,fallback:string):string{
 if(typeof raw!=='string')return fallback;
 // Keep the tail: long ids share their head and differ at the end (native-wait:<cid>:<timestamp>).
 const clean=raw.replace(/[^a-zA-Z0-9._-]/g,'').slice(-48);
 return clean||fallback;
}

const FIXED_NOTICE_IDS=new Set(['notice-count-pill','notice-clear-pill']);
function isRowId(raw:unknown):boolean{
 return typeof raw==='string'&&(raw.startsWith('activity-row-')||raw.startsWith('notice-')&&!FIXED_NOTICE_IDS.has(raw));
}

function formatSetCommand(fullKey:string,c:CachedRectCmd):string{
 return `SET ${fullKey} ${c.ownerHwnd} ${c.physX} ${c.physY} ${c.physW} ${c.physH} ${c.physR} ${c.sigma} ${c.scaleStr}`;
}

function windowPhysOrigin(win:BrowserWindow,bounds:Electron.Rectangle,scale:number):{x:number;y:number}{
 try{
  const phys=screen.dipToScreenRect(win,{x:Math.round(bounds.x),y:Math.round(bounds.y),width:1,height:1});
  return {x:Math.round(phys.x),y:Math.round(phys.y)};
 }catch{
  return {x:Math.round(bounds.x*scale),y:Math.round(bounds.y*scale)};
 }
}

const RETRY_DELAYS=[250,1000,4000,60000];
const HEALTHY_MS=30000;
const MAX_ROW_SLOTS=32;
// A helper that has not confirmed a move for this long no longer gets to move the windows.
const MOVE_ACK_MS=250;
export type SpawnHelper=(exe:string,args:string[],options:SpawnOptions)=>ChildProcess;

export class DcompGlassManager {
 private child?:ChildProcess;
 private ready=false;
 private disposed=false;
 private stdoutBuf='';
 private activeKeys=new Map<string,Set<string>>();
 private lastSent=new Map<string,string>();
 private lastRectCmds=new Map<string,CachedRectCmd>();
 private lastWindowState=new Map<string,{physX:number;physY:number;scale:number}>();
 private ownerWindows=new Map<string,BrowserWindow>();
 private rowKeys=new Set<string>();
 // Where the helper is taking each window, in DIP. getBounds() lags behind until it arrives.
 private targets=new Map<string,{x:number;y:number}>();
 private unconfirmedMoveAt?:number;
 private failures=0;
 private readyAt=0;
 private cooldown?:NodeJS.Timeout;
 readonly supported:boolean;

 constructor(private readonly exePath:string,private readonly spawnHelper:SpawnHelper=spawn){
  this.supported=process.platform==='win32'&&fs.existsSync(exePath);
 }

 start():boolean{
  if(this.disposed||!this.supported)return false;
  if(this.child)return true;
  if(this.cooldown)return false;
  try{
   const proc=this.spawnHelper(this.exePath,['--parent-pid',String(process.pid)],{
    windowsHide:true,
    stdio:['pipe','pipe','ignore'],
   });
   this.child=proc;
   this.ready=false;
   this.readyAt=0;
   this.stdoutBuf='';
   // Pipe write failures surface asynchronously; the exit handler owns recovery.
   proc.stdin?.on('error',()=>{});
   proc.stdout?.on('data',(chunk:Buffer)=>{
    if(this.child!==proc)return;
    this.stdoutBuf+=chunk.toString('utf8');
    let nl:number;
    while((nl=this.stdoutBuf.indexOf('\n'))>=0){
     const line=this.stdoutBuf.slice(0,nl).trim();
     this.stdoutBuf=this.stdoutBuf.slice(nl+1);
     this.handleStdoutLine(line);
    }
   });
   proc.on('error',()=>this.helperLost(proc));
   proc.on('exit',()=>this.helperLost(proc));
   return true;
  }catch{
   this.helperLost(undefined);
   return false;
  }
 }

 private helperLost(proc:ChildProcess|undefined){
  if(this.disposed||this.child!==proc)return;
  this.child=undefined;
  this.ready=false;
  this.unconfirmedMoveAt=undefined;
  this.lastSent.clear();
  if(this.readyAt&&Date.now()-this.readyAt>=HEALTHY_MS)this.failures=0;
  this.readyAt=0;
  const delay=RETRY_DELAYS[Math.min(this.failures++,RETRY_DELAYS.length-1)];
  this.cooldown=setTimeout(()=>{
   this.cooldown=undefined;
   if(this.lastRectCmds.size)this.start();
  },delay);
  this.cooldown.unref();
 }

 private handleStdoutLine(line:string){
  if(!line)return;
  if(line==='READY'){
   this.ready=true;
   this.readyAt=Date.now();
   // A new helper has no slots: lastRectCmds already includes every move and hide made before READY.
   this.lastSent.clear();
   for(const [key,entry] of this.lastRectCmds)this.sendSet(key,entry);
   return;
  }
  if(line==='MOVED'){this.unconfirmedMoveAt=undefined;return;}
  if(line.startsWith('RAISE ')){
   const parts=line.split(' ');
   const ownerKey=parts[2];
   const win=ownerKey?this.ownerWindows.get(ownerKey):undefined;
   if(win&&!win.isDestroyed()&&win.isVisible()){
    try{
     if(process.platform==='win32')win.setAlwaysOnTop(true,'pop-up-menu');
     win.moveTop();
    }catch{}
   }
  }
 }

 private writeStdin(line:string){
  const stdin=this.child?.stdin;
  if(!stdin||stdin.destroyed||!stdin.writable)return;
  try{stdin.write(line+'\n');}catch{}
 }

 // Lines for a helper that is not ready are dropped; READY reconciles from lastRectCmds.
 private sendRaw(line:string){
  if(!this.disposed&&this.ready)this.writeStdin(line);
 }

 private sendSet(key:string,entry:CachedRectCmd){
  if(!this.ready)return;
  const cmd=formatSetCommand(key,entry);
  if(this.lastSent.get(key)===cmd)return;
  this.lastSent.set(key,cmd);
  this.sendRaw(cmd);
 }

 private pruneOwners(){
  for(const [hwnd,win] of this.ownerWindows)if(win.isDestroyed())this.ownerWindows.delete(hwnd);
 }

 // Rows scroll in and out, so departed ones stay hidden for reuse and only the oldest slots are destroyed.
 private trimRowSlots(){
  for(const key of this.rowKeys){
   if(this.rowKeys.size<=MAX_ROW_SLOTS)return;
   if(this.lastRectCmds.has(key))continue;
   this.rowKeys.delete(key);
   this.sendRaw(`REMOVE ${key}`);
  }
 }

 syncWindow(prefix:string,win:BrowserWindow,rects:GlassRectInput[],sigma=GLASS_PRESETS[DEFAULT_GLASS_PRESET].sigma){
  if(this.disposed||!this.supported)return;
  const cleanPrefix=sanitizeId(prefix,'w');
  if(!win||win.isDestroyed()||!win.isVisible()||!rects.length){
   this.hidePrefix(cleanPrefix);
   return;
  }
  const ownerHwnd=hwndToString(win);
  if(ownerHwnd!=='0'&&this.ownerWindows.get(ownerHwnd)!==win){
   this.pruneOwners();
   this.ownerWindows.set(ownerHwnd,win);
  }
  const bounds={...win.getBounds(),...this.targets.get(cleanPrefix)};
  const display=screen.getDisplayMatching(bounds);
  const scale=display?.scaleFactor||1;
  const clampedSigma=Math.max(0,Math.min(60,Math.round(sigma*10)/10));
  const scaleStr=String(Math.round(scale*100)/100);
  const origin=windowPhysOrigin(win,bounds,scale);
  this.lastWindowState.set(cleanPrefix,{physX:origin.x,physY:origin.y,scale});

  const nextKeys=new Set<string>();
  const limited=rects.slice(0,16);
  for(let i=0;i<limited.length;i++){
   const r=limited[i];
   if(!r||![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.width<=0||r.height<=0)continue;
   const id=sanitizeId(r.id,String(i));
   const fullKey=`${cleanPrefix}:${id}`;
   nextKeys.add(fullKey);
   if(isRowId(r.id)){this.rowKeys.delete(fullKey);this.rowKeys.add(fullKey);}
   // Round each edge in physical pixels, as Chromium snaps the CSS box; whole-DIP rounding drifts at fractional DPI.
   const physX=Math.round(origin.x+r.x*scale);
   const physY=Math.round(origin.y+r.y*scale);
   const rawRadius=Number.isFinite(r.radius)?Math.max(0,r.radius):0;
   const physW=Math.max(1,Math.round(origin.x+(r.x+r.width)*scale)-physX);
   const physH=Math.max(1,Math.round(origin.y+(r.y+r.height)*scale)-physY);
   const physR=Math.min(Math.round(rawRadius*scale),Math.floor(Math.min(physW,physH)/2));
   const entry:CachedRectCmd={
    ownerHwnd,
    physX,
    physY,
    physW,
    physH,
    physR,
    sigma:clampedSigma,
    scaleStr,
   };
   this.lastRectCmds.set(fullKey,entry);
   this.sendSet(fullKey,entry);
  }

  const prevKeys=this.activeKeys.get(cleanPrefix);
  if(prevKeys){
   for(const oldKey of prevKeys){
    if(!nextKeys.has(oldKey)){
     this.lastSent.delete(oldKey);
     this.lastRectCmds.delete(oldKey);
     this.sendRaw(`HIDE ${oldKey}`);
    }
   }
  }
  this.trimRowSlots();
  if(nextKeys.size){
   this.activeKeys.set(cleanPrefix,nextKeys);
   if(!this.child)this.start();
  }else{
   this.activeKeys.delete(cleanPrefix);
   this.lastWindowState.delete(cleanPrefix);
  }
 }

 // Fast-path atomic drag translation: shifts all visible underlays for a window via BeginDeferWindowPos
 // without recomputing visual geometry. Returns false when DPI changed or no cached state exists.
 moveWindow(prefix:string,win:BrowserWindow):boolean{
  if(this.disposed||!this.supported||!this.child)return false;
  if(!win||win.isDestroyed()||!win.isVisible())return false;
  const cleanPrefix=sanitizeId(prefix,'w');
  const keys=this.activeKeys.get(cleanPrefix);
  const prev=this.lastWindowState.get(cleanPrefix);
  if(!keys||!keys.size||!prev)return false;
  const bounds={...win.getBounds(),...this.targets.get(cleanPrefix)};
  const display=screen.getDisplayMatching(bounds);
  const scale=display?.scaleFactor||1;
  if(Math.abs(scale-prev.scale)>0.01)return false;
  const next=windowPhysOrigin(win,bounds,scale);
  const dx=Math.round(next.x-prev.physX);
  const dy=Math.round(next.y-prev.physY);
  if(dx===0&&dy===0)return true;
  this.shiftCached(cleanPrefix,dx,dy);
  this.sendRaw(`MOVE_PREFIX ${cleanPrefix}: ${dx} ${dy}`);
  return true;
 }

 private shiftCached(prefix:string,dx:number,dy:number){
  const state=this.lastWindowState.get(prefix);
  if(state){state.physX+=dx;state.physY+=dy;}
  for(const key of this.activeKeys.get(prefix)??[]){
   const cached=this.lastRectCmds.get(key);
   if(cached){
    cached.physX+=dx;
    cached.physY+=dy;
    if(this.ready)this.lastSent.set(key,formatSetCommand(key,cached));
   }
  }
 }

 // Drag path: the helper moves the windows and their underlays in one DeferWindowPos batch, so no composed
 // frame shows one without the other. Moving a window from Electron first leaves its glass behind for several
 // frames. Returns false, with nothing sent, when the caller has to move the windows itself.
 moveTogether(moves:ReadonlyArray<{prefix:string;win:BrowserWindow;x:number;y:number}>):boolean{
  const stuck=this.unconfirmedMoveAt!==undefined&&Date.now()-this.unconfirmedMoveAt>MOVE_ACK_MS;
  if(this.disposed||!this.ready||stuck){this.targets.clear();return false;}
  const next=[];
  for(const {prefix,win,x,y} of moves){
   const clean=sanitizeId(prefix,'w'),owner=win.isDestroyed()?'0':hwndToString(win);
   if(owner==='0'){this.targets.clear();return false;}
   const bounds=win.getBounds(),known=this.targets.get(clean)??bounds;
   const scaleAt=(p:{x:number;y:number})=>screen.getDisplayMatching({...bounds,x:p.x,y:p.y})?.scaleFactor||1;
   const scale=scaleAt({x,y}),state=this.lastWindowState.get(clean);
   // Electron has to resize the window itself when the DPI changes.
   if(Math.abs(scale-(state?.scale??scaleAt(known)))>0.01){this.targets.clear();return false;}
   const phys=windowPhysOrigin(win,{...bounds,x,y},scale);
   next.push({clean,owner,x,y,phys,moved:known.x!==x||known.y!==y,dx:state?phys.x-state.physX:0,dy:state?phys.y-state.physY:0});
  }
  if(!next.some(m=>m.moved||m.dx||m.dy))return true;
  const line=['MOVE_GROUP'];
  for(const {clean,owner,x,y,phys,dx,dy} of next){
   this.targets.set(clean,{x,y});
   this.shiftCached(clean,dx,dy);
   line.push(`${clean}: ${owner} ${phys.x} ${phys.y} ${dx} ${dy}`);
  }
  this.unconfirmedMoveAt??=Date.now();
  this.sendRaw(line.join(' '));
  return true;
 }

 /** The drag is over: positions come from the windows again. */
 settle(){this.targets.clear();}

 hidePrefix(prefix:string){
  const cleanPrefix=sanitizeId(prefix,'w');
  const prevKeys=this.activeKeys.get(cleanPrefix);
  this.lastWindowState.delete(cleanPrefix);
  if(prevKeys&&prevKeys.size){
   for(const k of prevKeys){
    this.lastSent.delete(k);
    this.lastRectCmds.delete(k);
   }
   this.activeKeys.delete(cleanPrefix);
   this.sendRaw(`HIDE_PREFIX ${cleanPrefix}:`);
  }
 }

 removePrefix(prefix:string){
  const cleanPrefix=sanitizeId(prefix,'w');
  const prevKeys=this.activeKeys.get(cleanPrefix);
  this.lastWindowState.delete(cleanPrefix);
  if(prevKeys){
   for(const k of prevKeys){
    this.lastSent.delete(k);
    this.lastRectCmds.delete(k);
   }
   this.activeKeys.delete(cleanPrefix);
  }
  for(const k of this.rowKeys)if(k.startsWith(`${cleanPrefix}:`))this.rowKeys.delete(k);
  this.pruneOwners();
  this.sendRaw(`REMOVE_PREFIX ${cleanPrefix}:`);
 }

 dispose(){
  if(this.disposed)return;
  this.disposed=true;
  clearTimeout(this.cooldown);
  this.cooldown=undefined;
  this.activeKeys.clear();
  this.lastSent.clear();
  this.lastRectCmds.clear();
  this.lastWindowState.clear();
  this.ownerWindows.clear();
  this.rowKeys.clear();
  this.targets.clear();
  const proc=this.child;
  this.child=undefined;
  this.ready=false;
  if(!proc)return;
  try{proc.stdin?.write('QUIT\n');proc.stdin?.end();}catch{}
  setTimeout(()=>{
   if(proc.exitCode===null&&proc.signalCode===null){
    try{proc.kill();}catch{}
   }
  },300).unref();
 }
}
