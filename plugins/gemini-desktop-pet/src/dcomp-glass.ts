import {type BrowserWindow,screen} from 'electron';
import {spawn,type ChildProcess} from 'node:child_process';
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
 const clean=raw.replace(/[^a-zA-Z0-9._-]/g,'').slice(0,48);
 return clean||fallback;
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

export class DcompGlassManager {
 private child?:ChildProcess;
 private ready=false;
 private disposed=false;
 private pendingLines:string[]=[];
 private stdoutBuf='';
 private activeKeys=new Map<string,Set<string>>();
 private lastSent=new Map<string,string>();
 private lastRectCmds=new Map<string,CachedRectCmd>();
 private lastWindowState=new Map<string,{physX:number;physY:number;scale:number}>();
 private ownerWindows=new Map<string,BrowserWindow>();
 private restarts:number[]=[];

 constructor(private readonly exePath:string){}

 get supported():boolean{
  return process.platform==='win32'&&fs.existsSync(this.exePath);
 }

 start():boolean{
  if(this.disposed||!this.supported)return false;
  if(this.child&&this.child.exitCode===null&&this.child.signalCode===null)return true;
  try{
   const proc=spawn(this.exePath,['--parent-pid',String(process.pid)],{
    windowsHide:true,
    stdio:['pipe','pipe','ignore'],
   });
   this.child=proc;
   this.ready=false;
   this.stdoutBuf='';
   proc.stdout?.on('data',(chunk:Buffer)=>{
    this.stdoutBuf+=chunk.toString('utf8');
    let nl:number;
    while((nl=this.stdoutBuf.indexOf('\n'))>=0){
     const line=this.stdoutBuf.slice(0,nl).trim();
     this.stdoutBuf=this.stdoutBuf.slice(nl+1);
     this.handleStdoutLine(line);
    }
   });
   proc.on('error',()=>{
    if(this.child===proc){this.child=undefined;this.ready=false;}
   });
   proc.on('exit',()=>{
    if(this.child!==proc)return;
    this.child=undefined;
    this.ready=false;
    if(this.disposed)return;
    const now=Date.now();
    this.restarts=this.restarts.filter(t=>now-t<30000);
    if(this.restarts.length<3){
     this.restarts.push(now);
     const replay=[...this.lastSent.values()];
     this.lastSent.clear();
     if(replay.length){
      this.start();
      for(const line of replay)this.sendRaw(line);
     }
    }
   });
   return true;
  }catch{
   return false;
  }
 }

 private handleStdoutLine(line:string){
  if(!line)return;
  if(line==='READY'){
   this.ready=true;
   if(this.pendingLines.length){
    const queued=this.pendingLines.splice(0);
    for(const q of queued)this.writeStdin(q);
   }
   return;
  }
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

 private sendRaw(line:string){
  if(this.disposed)return;
  if(!this.child)this.start();
  if(this.ready)this.writeStdin(line);
  else{
   if(this.pendingLines.length>200)this.pendingLines.shift();
   this.pendingLines.push(line);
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
  if(ownerHwnd!=='0')this.ownerWindows.set(ownerHwnd,win);
  const bounds=win.getBounds();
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
   const dipRect={
    x:Math.round(bounds.x+r.x),
    y:Math.round(bounds.y+r.y),
    width:Math.max(1,Math.round(r.width)),
    height:Math.max(1,Math.round(r.height)),
   };
   let phys:{x:number;y:number;width:number;height:number};
   try{
    phys=screen.dipToScreenRect(win,dipRect);
   }catch{
    phys={
     x:Math.round(dipRect.x*scale),
     y:Math.round(dipRect.y*scale),
     width:Math.max(1,Math.round(dipRect.width*scale)),
     height:Math.max(1,Math.round(dipRect.height*scale)),
    };
   }
   const rawRadius=Number.isFinite(r.radius)?Math.max(0,r.radius):0;
   const physW=Math.max(1,Math.round(phys.width));
   const physH=Math.max(1,Math.round(phys.height));
   const physR=Math.min(Math.round(rawRadius*scale),Math.floor(Math.min(physW,physH)/2));
   const entry:CachedRectCmd={
    ownerHwnd,
    physX:Math.round(phys.x),
    physY:Math.round(phys.y),
    physW,
    physH,
    physR,
    sigma:clampedSigma,
    scaleStr,
   };
   const cmd=formatSetCommand(fullKey,entry);
   this.lastRectCmds.set(fullKey,entry);
   if(this.lastSent.get(fullKey)!==cmd){
    this.lastSent.set(fullKey,cmd);
    this.sendRaw(cmd);
   }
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
  if(nextKeys.size)this.activeKeys.set(cleanPrefix,nextKeys);
  else{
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
  const bounds=win.getBounds();
  const display=screen.getDisplayMatching(bounds);
  const scale=display?.scaleFactor||1;
  if(Math.abs(scale-prev.scale)>0.01)return false;
  const next=windowPhysOrigin(win,bounds,scale);
  const dx=Math.round(next.x-prev.physX);
  const dy=Math.round(next.y-prev.physY);
  if(dx===0&&dy===0)return true;
  prev.physX+=dx;
  prev.physY+=dy;
  for(const key of keys){
   const cached=this.lastRectCmds.get(key);
   if(cached){
    cached.physX+=dx;
    cached.physY+=dy;
    this.lastSent.set(key,formatSetCommand(key,cached));
   }
  }
  this.sendRaw(`MOVE_PREFIX ${cleanPrefix}: ${dx} ${dy}`);
  return true;
 }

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
   if(this.child)this.sendRaw(`HIDE_PREFIX ${cleanPrefix}:`);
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
  if(this.child)this.sendRaw(`REMOVE_PREFIX ${cleanPrefix}:`);
 }

 dispose(){
  if(this.disposed)return;
  this.disposed=true;
  this.pendingLines=[];
  this.activeKeys.clear();
  this.lastSent.clear();
  this.lastRectCmds.clear();
  this.lastWindowState.clear();
  this.ownerWindows.clear();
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
