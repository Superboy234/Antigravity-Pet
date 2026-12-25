import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import test,{after,before} from 'node:test';
import {FAR_MS,NEAR_MS} from '../pointer-sampling';
import {createTestDirectory} from './scratch';

// Boots the real main.ts against a fake Electron. Nothing is launched and the bridge is never contacted.
const data=path.join(createTestDirectory(),'data');
process.env.GEMINI_PET_DATA=data;
for(const name of ['GEMINI_PET_TEST','GEMINI_PET_HOST_PID','ANTIGRAVITY_LS_ADDRESS','GEMINI_PET_BOOT_ID'])delete process.env[name];
const cid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const quiet=<T extends object>(target:T):T=>new Proxy(target,{get:(o,k,r)=>k in o||typeof k==='symbol'||k==='then'?Reflect.get(o,k,r):()=>undefined});

let contentsId=0,cursorReads=0,trayMenus=0,winMoves=0;
const calls:string[]=[],toasts:string[]=[],windows:any[]=[];
let cursor={x:5000,y:5000};
class Contents extends EventEmitter {
 id=++contentsId;sent:any[][]=[];mainFrame={};session={setPermissionRequestHandler(){}};
 send(channel:string,...args:unknown[]){this.sent.push([channel,...structuredClone(args)]);}
 isDestroyed(){return false;}
 isLoadingMainFrame(){return false;}
}
class Window extends EventEmitter {
 webContents:any=quiet(new Contents());bounds:any;visible=false;
 constructor(public options:any){super();this.bounds={x:options.x??100,y:options.y??100,width:options.width,height:options.height};windows.push(this);return quiet(this);}
 getBounds(){return {...this.bounds};}
 setBounds(next:any){const moved=next.x!==this.bounds.x||next.y!==this.bounds.y;this.bounds={...this.bounds,...next};if(moved)this.emit('move');}
 setPosition(x:number,y:number){this.setBounds({x,y});}
 isVisible(){return this.visible;}isDestroyed(){return false;}isFocused(){return false;}
 show(){if(!this.visible){this.visible=true;this.emit('show');}}
 showInactive(){this.show();}
 hide(){if(this.visible){this.visible=false;this.emit('hide');}}
 async loadFile(){await wait(1);this.webContents.emit('did-finish-load');}
}
const image={isEmpty:()=>false,resize(){return image;}};
const display={id:1,scaleFactor:1,bounds:{x:0,y:0,width:1920,height:1080},workArea:{x:0,y:0,width:1920,height:1040}};
let invoke:(event:unknown,op:string,p?:unknown)=>Promise<any>;
const app:any=quiet(Object.assign(new EventEmitter(),{
 whenReady:()=>Promise.resolve(),requestSingleInstanceLock:()=>true,isReady:()=>true,
 quit:()=>calls.push('quit'),exit:(code:number)=>calls.push('exit:'+code),
 setAccessibilitySupportEnabled:()=>calls.push('accessibility'),
}));
class Toast extends EventEmitter {static isSupported(){return true;}constructor(private o:any){super();}show(){toasts.push(this.o.body);}}
const electron={app,BrowserWindow:Window,Notification:Toast,
 Menu:{setApplicationMenu(){},buildFromTemplate:(items:any[])=>{trayMenus++;return items;}},
 Tray:class{constructor(){return quiet(new EventEmitter());}},
 clipboard:{},nativeImage:{createFromPath:()=>image},nativeTheme:new EventEmitter(),net:{},shell:{},
 screen:Object.assign(new EventEmitter(),{getCursorScreenPoint:()=>{cursorReads++;return {...cursor};},getDisplayNearestPoint:()=>display,getDisplayMatching:()=>display,getAllDisplays:()=>[display],getPrimaryDisplay:()=>display}),
 ipcMain:{handle:(_:string,handler:typeof invoke)=>{invoke=handler;}},
 powerMonitor:Object.assign(new EventEmitter(),{getSystemIdleState:()=>'active'}),
 dialog:{showMessageBox:async()=>({response:0})},protocol:{registerSchemesAsPrivileged(){},handle(){},unhandle(){}},
};
class Glass {supported=true;start(){return true;}moveWindow(prefix:string){if(prefix==='win')winMoves++;return true;}syncWindow(){}hidePrefix(){}removePrefix(){}dispose(){}settle(){}moveTogether(){return false;}}
let events:(e:any)=>void,status:(connected:boolean)=>void;
const load=(Module as any)._load;
(Module as any)._load=function(request:string,...rest:unknown[]){
 if(request==='electron')return electron;
 if(request==='./dcomp-glass')return {DcompGlassManager:Glass};
 if(request==='./windows-glass')return {applyGlass:()=>'css',available:()=>false,dcompAvailable:()=>true,detectGlassEngine:()=>'dcomp'};
 const loaded=load.call(this,request,...rest);
 if(!/(^|\/)bridge$/.test(request))return loaded;
 return {...loaded,request:async()=>({apiVersion:1,id:'x',status:'failed',code:'test'}),stopBridge(){},
  startBridge:(e:typeof events,s:typeof status)=>{events=e;status=s;}};
};
const call=(w:any,op:string,p?:unknown)=>invoke({sender:w.webContents,senderFrame:w.webContents.mainFrame},op,p);
const take=(w:any)=>w.webContents.sent.splice(0) as any[][];
const states=(messages:any[][])=>messages.filter(m=>m[0]==='pet:state').map(m=>m[1]);
const hook=(n:number,event:string,at=Date.now(),extra={})=>events({kind:'activity',value:{version:1,id:`e${n}-${event}-${at}`,cid:cid(n),at,event,source:'hook',...extra}});
let overlay:any,card:any;
before(async()=>{
 require('../main');
 for(let n=0;n<200&&!(windows[0]?.visible&&events!==undefined);n++)await wait(10);
 [overlay,card]=windows;assert.ok(overlay?.visible,'main window did not open');
});
after(()=>{app.emit('before-quit');(Module as any)._load=load;});

test('the build hash arrives after the first window and accessibility stays automatic',async()=>{
 const ready=()=>JSON.parse(fs.readFileSync(path.join(data,'ui-state.json'),'utf8')).buildHash;
 for(let n=0;n<200&&!ready();n++)await wait(10);
 const constants=take(overlay).filter(m=>m[0]==='pet:constants').map(m=>m[1].constants.buildHash);
 assert.equal(constants[0],'');
 assert.match(constants.at(-1),/^[0-9a-f]{12}/);assert.equal(ready(),constants.at(-1));
 assert.ok(!calls.includes('accessibility'));assert.ok(!calls.some(c=>c.startsWith('exit')));
});

test('a replayed backlog is applied per event but shown once, and old results raise no toast',async()=>{
 status(false);take(overlay);take(card);toasts.length=0;
 const old=Date.now()-600000;
 for(let n=1;n<=40;n++)hook(n,'Stop',old+n,{fullyIdle:true});
 assert.equal(states(take(overlay)).length,0);
 status(true);
 const shown=states(take(overlay));
 assert.equal(shown.length,1);assert.equal(shown[0].noticeCount,40);
 await wait(20);assert.equal(states(take(overlay)).length,0);
 events({kind:'foreground',value:{ok:true,foreground:false,observedAt:Date.now()}});
 assert.deepEqual(toasts,[]);
 hook(41,'Stop',Date.now(),{fullyIdle:true});await wait(5);
 events({kind:'foreground',value:{ok:true,foreground:false,observedAt:Date.now()}});
 assert.equal(toasts.length,1);
 await call(card,'dismiss',{cid:cid(41)});
});

test('live activity reaches the windows without another trigger',async()=>{
 take(overlay);hook(50,'PreInvocation');hook(50,'PostInvocation',Date.now()+1);
 await wait(20);
 const shown=states(take(overlay));
 assert.equal(shown.length,1);assert.equal(shown[0].action,'thinking');
 // Same visible state: nothing to send.
 hook(50,'PreInvocation',Date.now()+2);await wait(20);
 assert.equal(states(take(overlay)).length,0);
});

test('an open notification sheet sends the list to the card and only a count to the overlay',async()=>{
 await call(card,'toggle-notifications',{open:true});
 const [forOverlay]=states(take(overlay)).slice(-1),[forCard]=states(take(card)).slice(-1);
 assert.equal(forOverlay.noticeCount,40);assert.deepEqual(forOverlay.state.notices,[]);
 assert.equal(forCard.state.notices.length,40);assert.equal(forCard.character,undefined);
 const snapshot=await call(overlay,'snapshot');
 assert.equal(snapshot.state.notices.length,40);assert.ok(snapshot.character.actions);assert.equal(snapshot.glassEngine,'dcomp');
 await call(card,'toggle-notifications',{open:false});
});

test('size steps coalesce the ui-state write and leave the tray menu alone',async()=>{
 await wait(200);
 const file=path.join(data,'ui-state.json'),before=fs.readFileSync(file,'utf8'),menus=trayMenus;
 for(let size=181;size<=200;size++)await call(overlay,'configure',{size});
 assert.equal(fs.readFileSync(file,'utf8'),before);assert.equal(trayMenus,menus);
 await wait(300);
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).settings.size,200);
 await call(overlay,'configure',{mini:true});assert.equal(trayMenus,menus+1);
 await call(overlay,'configure',{mini:false});assert.equal(trayMenus,menus+2);
});

test('every way of hiding the card tells its renderer once',async()=>{
 await call(card,'card-layout',{visible:true,width:300,height:60,radius:20});
 assert.equal(card.visible,true);
 const visibility=()=>take(card).filter(m=>m[0]==='pet:visibility').map(m=>m[1]);
 assert.deepEqual(visibility(),[true]);
 electron.powerMonitor.emit('lock-screen');assert.deepEqual(visibility(),[false]);
 electron.powerMonitor.emit('unlock-screen');assert.deepEqual(visibility(),[true]);
 card.webContents.emit('render-process-gone');assert.deepEqual(visibility(),[false]);
});

test('the cursor is polled slowly only while it is far from the hit regions',async t=>{
 const region={x:200,y:300,width:100,height:100};
 // Read the requested delays: a loaded machine makes counting ticks in real time unreliable.
 const real=globalThis.setTimeout,delays:number[]=[];
 globalThis.setTimeout=((run:any,ms:number,...rest:any[])=>{if(run?.name==='sampleHover')delays.push(ms);return real(run,ms,...rest);}) as any;
 t.after(()=>{globalThis.setTimeout=real;});
 const settle=async()=>{const from=delays.length,reads=cursorReads;for(let n=0;n<1000&&delays.length<from+3;n++)await wait(10);assert.ok(cursorReads>=reads+3);return delays.slice(from);};
 cursor={x:5000,y:5000};await call(overlay,'regions',[region]);
 assert.deepEqual([...new Set(await settle())],[FAR_MS]);
 // Moving the regions under a distant sampler must not wait for its slow timer.
 take(overlay);cursor={x:overlay.bounds.x+10,y:overlay.bounds.y+10};
 await call(overlay,'regions',[{x:0,y:0,width:100,height:100}]);
 assert.deepEqual(take(overlay).filter(m=>m[0]==='pet:proximity').map(m=>m[1]),[true]);
 assert.deepEqual([...new Set(await settle())],[NEAR_MS]);
});

test('a drag step moves the glass once',async()=>{
 await call(overlay,'character-bounds',{id:(await call(overlay,'snapshot')).character.id,bounds:null});
 await call(overlay,'drag-start',{x:10,y:10});
 const moved=async(from:any)=>{for(let n=0;n<500&&overlay.bounds.x===from.x&&overlay.bounds.y===from.y;n++)await wait(10);assert.notDeepEqual(overlay.bounds,from);await wait(40);};
 const start={...overlay.bounds};
 cursor={x:cursor.x-40,y:cursor.y-40};await moved(start);
 const from={...overlay.bounds};winMoves=0;
 cursor={x:cursor.x-20,y:cursor.y-20};await moved(from);
 assert.equal(winMoves,1);
 await call(overlay,'drag-end',{released:true});
});

test('a layout message makes the next broadcast send a full frame',async()=>{
 await call(overlay,'configure',{size:200});take(overlay);
 await call(overlay,'configure',{size:200});assert.equal(states(take(overlay)).length,0);
 const {x,y}=overlay.bounds;
 overlay.setPosition(x+5,y);overlay.setPosition(x,y);
 assert.ok(take(overlay).some(m=>m[0]==='pet:layout'));
 await call(overlay,'configure',{size:200});assert.equal(states(take(overlay)).length,1);
});

test('a reloaded window receives the constants again before its first frame',()=>{
 take(overlay);overlay.webContents.emit('did-finish-load');
 const [constants,frame]=take(overlay);
 assert.equal(constants[0],'pet:constants');assert.equal(frame[0],'pet:state');assert.equal(frame[2],constants[1].revision);
 assert.ok(constants[1].constants.character.actions);assert.equal(frame[1].character,undefined);
});
