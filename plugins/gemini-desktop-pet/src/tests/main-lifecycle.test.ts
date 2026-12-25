import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import test,{after,before} from 'node:test';
import {createTestDirectory} from './scratch';

// Boots the real main.ts against a fake Electron whose windows can be hidden, closed and destroyed.
const data=path.join(createTestDirectory(),'data');
process.env.GEMINI_PET_DATA=data;
for(const name of ['GEMINI_PET_TEST','GEMINI_PET_HOST_PID','ANTIGRAVITY_LS_ADDRESS','GEMINI_PET_BOOT_ID'])delete process.env[name];
const cid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const quiet=<T extends object>(target:T):T=>new Proxy(target,{get:(o,k,r)=>k in o||typeof k==='symbol'||k==='then'?Reflect.get(o,k,r):()=>undefined});
const hour=3600000;

const conversation=(n:number,state:string,age:number)=>({cid:cid(n),state,at:Date.now()-age,source:'hook',title:'t'+n,answer:'',caption:'',draft:'',unread:false,dismissedAt:0,history:[]});
fs.mkdirSync(data,{recursive:true});
fs.writeFileSync(path.join(data,'state.json'),JSON.stringify({schemaVersion:3,seen:[],notices:[],settings:{notifications:false},
 conversations:{[cid(90)]:conversation(90,'error',5*24*hour)}}));

let cursor={x:5000,y:5000};
let ids=0,reloads=0;const windows:any[]=[],glass:string[]=[];
class Contents extends EventEmitter {
 id=++ids;sent:any[][]=[];mainFrame={};session={setPermissionRequestHandler(){}};
 send(channel:string,...args:unknown[]){this.sent.push([channel,...structuredClone(args)]);}
 reload(){reloads++;}
 isDestroyed(){return false;}isLoadingMainFrame(){return false;}
}
class Window extends EventEmitter {
 webContents:any=quiet(new Contents());bounds:any;visible=false;destroyed=false;
 constructor(options:any){super();this.bounds={x:options.x??100,y:options.y??100,width:options.width,height:options.height};windows.push(this);return quiet(this);}
 alive(){if(this.destroyed)throw Error('Object has been destroyed');}
 getBounds(){return {...this.bounds};}
 setBounds(next:any){this.bounds={...this.bounds,...next};}
 isVisible(){this.alive();return this.visible;}isDestroyed(){return this.destroyed;}isFocused(){return false;}
 show(){this.alive();if(!this.visible){this.visible=true;this.emit('show');}}
 showInactive(){this.show();}
 hide(){this.alive();if(this.visible){this.visible=false;this.emit('hide');}}
 close(){let prevented=false;this.emit('close',{preventDefault(){prevented=true;}});if(!prevented)this.destroy();}
 destroy(){this.destroyed=true;this.visible=false;this.emit('closed');}
 async loadFile(){await wait(1);this.webContents.emit('did-finish-load');}
}
const image={isEmpty:()=>false,resize(){return image;}};
const display={id:1,scaleFactor:1,bounds:{x:0,y:0,width:1920,height:1080},workArea:{x:0,y:0,width:1920,height:1040}};
let invoke:(event:unknown,op:string,p?:unknown)=>Promise<any>;
const app:any=quiet(Object.assign(new EventEmitter(),{whenReady:()=>Promise.resolve(),requestSingleInstanceLock:()=>true,isReady:()=>true}));
const nativeTheme=new EventEmitter(),powerMonitor=Object.assign(new EventEmitter(),{getSystemIdleState:()=>'active'});
const electron={app,BrowserWindow:Window,nativeTheme,powerMonitor,
 Notification:class extends EventEmitter{static isSupported(){return false;}},
 Menu:{setApplicationMenu(){},buildFromTemplate:(items:any[])=>items},
 Tray:class{constructor(){return quiet(new EventEmitter());}},
 clipboard:{},nativeImage:{createFromPath:()=>image},net:{},
 screen:Object.assign(new EventEmitter(),{getCursorScreenPoint:()=>({...cursor}),getDisplayNearestPoint:()=>display,getDisplayMatching:()=>display,getAllDisplays:()=>[display]}),
 ipcMain:{handle:(_:string,handler:typeof invoke)=>{invoke=handler;}},
 dialog:{showMessageBox:async()=>({response:0})},protocol:{registerSchemesAsPrivileged(){},handle(){},unhandle(){}},
};
class Glass {supported=true;start(){return true;}moveWindow(){return true;}syncWindow(prefix:string){glass.push('sync:'+prefix);}hidePrefix(prefix:string){glass.push('hide:'+prefix);}removePrefix(){}dispose(){}settle(){settled++;}
 moveTogether(moves:any[]){if(!together)return false;grouped.push(moves);return true;}}
let together=false,settled=0;const grouped:any[][]=[];
let glassAllowed=true,caps:any={send:true,createWithoutProject:true};
let events:(e:any)=>void,status:(connected:boolean)=>void,reconcile:(values:any[])=>void;
const requests:Array<{op:string;params:any}>=[];
let reply:(op:string,params:any)=>any=()=>({status:'failed',code:'test'});
const load=(Module as any)._load;
(Module as any)._load=function(request:string,...rest:unknown[]){
 if(request==='electron')return electron;
 if(request==='./dcomp-glass')return {DcompGlassManager:Glass};
 if(request==='./windows-glass')return {applyGlass:()=>'css',available:()=>false,dcompAvailable:()=>glassAllowed,detectGlassEngine:()=>'dcomp'};
 const loaded=load.call(this,request,...rest);
 if(!/(^|\/)bridge$/.test(request))return loaded;
 return {...loaded,capabilities:()=>({...loaded.capabilities(),...caps}),stopBridge(){},
  request:async(op:string,params:any)=>{requests.push({op,params});return {apiVersion:1,id:'x',...await reply(op,params)};},
  startBridge:(e:typeof events,s:typeof status,r:typeof reconcile)=>{events=e;status=s;reconcile=r;}};
};
const call=(w:any,op:string,p?:unknown)=>invoke({sender:w.webContents,senderFrame:w.webContents.mainFrame},op,p);
const take=(w:any)=>w.webContents.sent.splice(0) as any[][];
const frame=(w:any)=>call(w,'snapshot');
const hook=(n:number,event:string,at=Date.now(),extra={})=>({version:1,id:`e${n}-${event}-${at}`,cid:cid(n),at,event,source:'hook',...extra});
const live=async(...values:any[])=>{for(const value of values)events({kind:'activity',value});await wait(10);};
const stored=()=>JSON.parse(fs.readFileSync(path.join(data,'state.json'),'utf8'));
const inbox=(value:object)=>{fs.writeFileSync(path.join(data,'inbox',Math.random().toString(36).slice(2)+'.json'),JSON.stringify(value));};
async function until(check:()=>unknown,ms=30000){for(const end=Date.now()+ms;Date.now()<end;await wait(10))if(check())return;assert.fail('timed out');}
let overlay:any,card:any;
before(async()=>{
 require('../main');
 await until(()=>windows[0]?.visible&&events!==undefined&&windows[1]);
 [overlay,card]=windows;status(true);
});
after(()=>{app.emit('before-quit');(Module as any)._load=load;});

test('an error from last week does not hold the pose, and a fresh one lets go at its expiry without another event',async()=>{
 assert.equal((await frame(overlay)).action,'idle');
 await live(hook(91,'PostToolUse',Date.now()-hour+1500,{error:true}));
 assert.equal((await frame(overlay)).action,'error');
 take(overlay);
 await until(()=>overlay.webContents.sent.some((m:any[])=>m[0]==='pet:state'&&m[1].action==='idle'));
 assert.equal((await frame(overlay)).primary,undefined);
});

test('dismissing or viewing an error settles the pose even without notices',async()=>{
 await live(hook(1,'PostToolUse',Date.now(),{error:true}));
 assert.equal((await frame(overlay)).action,'error');
 await call(card,'dismiss-activity',{cid:cid(1)});
 assert.notEqual((await frame(overlay)).action,'error');
 await live(hook(2,'PostToolUse',Date.now(),{error:true}));
 assert.equal((await frame(overlay)).action,'error');
 events({kind:'foreground',value:{ok:true,foreground:true,cid:cid(2),observedAt:Date.now()}});
 assert.notEqual((await frame(overlay)).action,'error');
});

test('a replayed turn without a Stop expires only while native activity reads are unavailable',async()=>{
 const old=hook(3,'PreInvocation',Date.now()-3*hour);
 caps={...caps,activityRead:true};
 await live(old);assert.equal((await frame(overlay)).activeCount,1);
 caps={...caps,activityRead:false};
 status(false);status(true);reconcile([old]);
 assert.equal((await frame(overlay)).activeCount,0);
});

const minis=()=>windows.filter(w=>w.webContents.id>2&&!w.destroyed);
async function ready(w:any){await wait(5);await call(w,'mini-ready');assert.equal(w.visible,true);}
const openReply=(n:number)=>call(overlay,'chat',{cid:cid(n)});

test('a collapsed draft keeps its own window when another conversation or a new chat opens',async()=>{
 await openReply(10);const [a]=minis();await ready(a);
 await call(a,'mini-close',{keepDraft:true});assert.equal(a.visible,false);
 await openReply(11);
 const b=minis().at(-1);assert.notEqual(b,a);await ready(b);
 assert.equal((await frame(b)).miniTarget,cid(11));
 // The parked window can neither send nor retarget anything.
 await assert.rejects(call(a,'send',{text:'draft for A'}));
 assert.equal(a.visible,false);
 await call(b,'mini-close',{keepDraft:true});
 await call(overlay,'new');
 const fresh=minis().at(-1);assert.ok(fresh!==a&&fresh!==b);await ready(fresh);
 assert.equal((await frame(fresh)).miniTarget,undefined);
 await call(fresh,'mini-close');assert.equal(fresh.destroyed,true);
 take(a);await openReply(10);
 assert.equal(a.visible,true);assert.equal((await frame(a)).miniTarget,cid(10));
 assert.ok(take(a).some(m=>m[0]==='pet:visibility'&&m[1]===true));
 reply=(_,params)=>({status:'confirmed',code:'ok',value:{cid:params.cid}});requests.length=0;
 await call(a,'send',{text:'for A'});
 assert.deepEqual(requests.filter(r=>r.op==='chat.send').map(r=>r.params.cid),[cid(10)]);
 await call(a,'mini-close');
 // Without a target the last collapsed draft comes back.
 await call(overlay,'chat');assert.equal(b.visible,true);assert.equal((await frame(b)).miniTarget,cid(11));
 await call(b,'mini-close');assert.equal(minis().length,0);
});

test('a parked draft window that dies is forgotten',async()=>{
 await openReply(12);const a=minis().at(-1);await ready(a);await call(a,'mini-close',{keepDraft:true});
 await openReply(13);const b=minis().at(-1);await ready(b);
 a.webContents.emit('render-process-gone');
 await call(b,'mini-close');await openReply(12);
 const again=minis().at(-1);assert.notEqual(again,a);await ready(again);await call(again,'mini-close');
});

test('a parked draft returns even when another composer is still loading',async()=>{
 await openReply(14);const a=minis().at(-1);await ready(a);await call(a,'mini-close',{keepDraft:true});
 await call(overlay,'new');const loading=minis().at(-1);assert.notEqual(loading,a);
 await openReply(14);
 assert.equal(loading.destroyed,true);assert.equal(a.visible,true);assert.equal((await frame(a)).miniTarget,cid(14));
 assert.deepEqual(minis(),[a]);await wait(10);
 // Without a parked draft the loading window is retargeted, not replaced.
 await call(a,'mini-close');
 await call(overlay,'new');const b=minis().at(-1);await openReply(15);
 assert.deepEqual(minis(),[b]);await ready(b);assert.equal((await frame(b)).miniTarget,cid(15));
 await call(b,'mini-close');
});

test('a request made while a composer closes opens afterwards',async()=>{
 await openReply(16);const a=minis().at(-1);await ready(a);
 await call(a,'mini-motion-origin',{exit:true});await openReply(17);
 assert.deepEqual(minis(),[a]);
 await call(a,'mini-close');
 const b=minis().at(-1);assert.notEqual(b,a);await ready(b);assert.equal((await frame(b)).miniTarget,cid(17));
 await call(b,'mini-motion-origin',{exit:true});await call(overlay,'new');
 await call(b,'mini-close',{keepDraft:true});await until(()=>minis().length===2);
 const c=minis().at(-1);await ready(c);assert.equal((await frame(c)).miniTarget,undefined);assert.equal(b.visible,false);
 await call(c,'mini-close');await openReply(17);assert.equal(b.visible,true);await call(b,'mini-close');
 await wait(5);assert.equal(minis().length,0);
});

test('a dismissed running card stays away for the rest of its turn',async()=>{
 const cids=async()=>(await frame(card)).activities.map((a:any)=>a.cid).filter((id:string)=>id===cid(40));
 await live(hook(40,'PreInvocation',Date.now(),{turnStarted:true}));assert.equal((await cids()).length,1);
 await call(card,'dismiss-activity',{cid:cid(40)});assert.equal((await cids()).length,0);
 const step=hook(40,'PostToolUse',Date.now()+1);
 await live(step);assert.equal((await cids()).length,0);
 // A reconnect restores the turn that is already known.
 status(false);status(true);reconcile([step]);assert.equal((await cids()).length,0);
 await live(hook(40,'PreInvocation',Date.now()+2,{turnStarted:true}));assert.equal((await cids()).length,1);
 await call(card,'dismiss-activity',{cid:cid(40)});
 await live(hook(40,'PreToolUse',Date.now()+3,{tool:'ask_question'}));assert.equal((await cids()).length,1);
 await live(hook(40,'Stop',Date.now()+4,{fullyIdle:true}));
});

test('a dismissed waiting card stays away when a reconnect replays what it already knew',async()=>{
 const shown=async()=>(await frame(card)).activities.some((a:any)=>a.cid===cid(42)),at=Date.now();
 const values=[hook(42,'PreInvocation',at,{turnStarted:true}),hook(42,'VisibleState',at+1,{source:'visible-ui',public:'waiting'})];
 await live(...values);assert.equal(await shown(),true);
 await call(card,'dismiss-activity',{cid:cid(42)});assert.equal(await shown(),false);
 for(let i=0;i<2;i++){status(false);status(true);reconcile(values);assert.equal(await shown(),false);}
 await live(hook(42,'Stop',at+5,{fullyIdle:true}));
});

test('a dismissed running card stays away when its last event is replayed after the seen list rolled over',async()=>{
 const shown=async()=>(await frame(card)).activities.some((a:any)=>a.cid===cid(43)),at=Date.now();
 const start=hook(43,'PreInvocation',at,{turnStarted:true});
 await live(start);await call(card,'dismiss-activity',{cid:cid(43)});assert.equal(await shown(),false);
 await live(...Array.from({length:2100},(_,i)=>hook(44,'PostToolUse',at+1+i)));
 status(false);status(true);reconcile([start]);assert.equal(await shown(),false);
 await live(hook(43,'Stop',at+5,{fullyIdle:true}),hook(44,'Stop',at+3000,{fullyIdle:true}));
});

test('a partial character outline is replaced once, and a complete one is final',async()=>{
 const {id}=(await frame(overlay)).character;
 const report=async(width:number,complete?:boolean)=>{
  take(overlay);await call(overlay,'character-bounds',{id,bounds:{x:.2,y:.2,width,height:.5},complete});
  return take(overlay).some(m=>m[0]==='pet:layout');
 };
 assert.equal(await report(.3,false),true);
 assert.equal(await report(.6,true),true);
 assert.equal(await report(.4,true),false);
});

test('a blocked idle action resolves without playing, an unknown one rejects',async()=>{
 await live(hook(41,'PostToolUse',Date.now(),{error:true}));
 const before=await frame(overlay),id=Object.keys(before.character.actions)[0];
 assert.equal(before.action,'error');
 assert.equal((await call(overlay,'action',{id})).played,false);
 assert.equal((await frame(overlay)).actionInstance,0);
 await assert.rejects(call(overlay,'action',{id:'nope'}),/未宣告/);
 await call(card,'dismiss-activity',{cid:cid(41)});
});

test('failed candidate lookups reject instead of looking empty',async()=>{
 await openReply(18);const a=minis().at(-1);await ready(a);
 reply=()=>({status:'failed',code:'test'});await assert.rejects(call(a,'context-candidates',{kind:'file',query:'x'}));
 reply=()=>({status:'confirmed',code:'ok',value:[]});assert.deepEqual(await call(a,'context-candidates',{kind:'file',query:'x'}),[]);
 await call(a,'mini-close');
});

test('a failed inline reply never reaches another composer and is not reported as moved unless it was',async()=>{
 const failing=(w:any,n:number)=>{
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  reply=async op=>{if(op==='chat.send')await gate;return {status:'failed',code:'test'};};requests.length=0;
  return {result:call(w,'inline-reply',{conversationId:cid(n),text:'reply for '+n}),release};
 };
 let sending=failing(card,20);
 await openReply(21);const b=minis().at(-1);await ready(b);
 sending.release();let result=await sending.result;
 assert.equal(result.ok,false);assert.ok(!result.fallbackMini);assert.match(result.error,/保留在卡片/);
 let shown=await frame(b);assert.equal(shown.miniTarget,cid(21));assert.equal(shown.miniDraft,undefined);
 // Its own hidden composer takes the text next to the draft it already has.
 await call(b,'mini-close',{keepDraft:true});
 sending=failing(card,21);sending.release();result=await sending.result;
 assert.equal(result.fallbackMini,true);assert.equal(b.visible,true);
 shown=await frame(b);assert.equal(shown.miniTarget,cid(21));assert.equal(shown.miniDraft,'reply for 21');
 await call(b,'mini-close',{keepDraft:true});
 // The composer takes the same words only once, so a repeat stays on the card.
 sending=failing(card,21);sending.release();result=await sending.result;
 assert.ok(!result.fallbackMini);assert.match(result.error,/保留在卡片/);assert.equal(b.visible,false);
 // Nothing in the way: a separate composer takes it, once it is really there.
 sending=failing(card,20);sending.release();
 await until(()=>minis().length===2);
 const c=minis().at(-1);await ready(c);result=await sending.result;
 assert.equal(result.fallbackMini,true);shown=await frame(c);
 assert.equal(shown.miniTarget,cid(20));assert.equal(shown.miniDraft,'reply for 20');
 assert.equal(requests.filter(r=>r.op==='chat.send').length,1);
 await call(c,'mini-close');
 // The composer never loads: the card must keep the only copy.
 sending=failing(card,20);sending.release();
 await until(()=>minis().length===2);minis().at(-1).close();
 assert.ok(!(await sending.result).fallbackMini);
 await call(overlay,'chat');await call(b,'mini-close');assert.equal(minis().length,0);
});

test('a card reply with an unknown result is looked up before it is sent again, and never copied to the quick chat',async()=>{
 const text='reply for 22',sends=()=>requests.filter(r=>r.op==='chat.send').length;
 let receipt:any={status:'failed',code:'test'};
 reply=op=>op==='chat.receipt'?receipt:{status:'unknown',code:'timeout'};requests.length=0;
 const send=(retryOf?:string,words=text)=>call(card,'inline-reply',{conversationId:cid(22),text:words,retryOf});
 const first=await send();
 assert.equal(first.ok,false);assert.match(first.operationId,/^[0-9a-f-]{36}$/);
 // Still unknown: the card keeps the only copy, and the quick chat offers the lookup.
 let result=await send(first.operationId);
 assert.equal(result.ok,false);assert.ok(!result.fallbackMini);assert.match(result.error,/保留在卡片/);
 assert.equal(result.operationId,first.operationId);
 const w=minis().at(-1);await ready(w);
 const shown=await frame(w);
 assert.equal(shown.miniTarget,cid(22));assert.equal(shown.miniDraft,undefined);assert.equal(shown.miniUnknown,true);
 await call(w,'mini-close');
 const settled=(status:string,id=first.operationId)=>({status:'confirmed',code:'ok',value:{operationId:id,cid:cid(22),status,phase:'finished',code:'ok'}});
 receipt=settled('confirmed');
 assert.deepEqual(await send(first.operationId),{ok:true});
 assert.equal(sends(),1);
 // The same words without that link are a new message, and one that failed may be sent again.
 const second=await send();assert.equal(sends(),2);
 receipt=settled('failed',second.operationId);
 reply=op=>op==='chat.receipt'?receipt:{status:'confirmed',code:'ok',value:{cid:cid(22)}};
 assert.deepEqual(await send(second.operationId),{ok:true});assert.equal(sends(),3);
 // A send of another conversation proves nothing about this one.
 await call(card,'inline-reply',{conversationId:cid(23),text,retryOf:first.operationId});assert.equal(sends(),4);
 assert.equal(minis().length,0);
});

test('a drag asks for one grouped move per position, and ends there even if the windows lag behind',async()=>{
 await call(overlay,'character-bounds',{id:(await call(overlay,'snapshot')).character.id,bounds:null});
 const from={...overlay.bounds};
 cursor={x:from.x+10,y:from.y+10};
 const step=async(dx:number)=>{cursor={x:cursor.x+dx,y:cursor.y};await wait(80);};
 together=true;grouped.length=0;
 await call(overlay,'drag-start',{x:10,y:10});
 await step(30);await step(20);
 assert.deepEqual(grouped.map(m=>m.find(v=>v.prefix==='win').x),[from.x+30,from.x+50]);
 // Only the helper moves them, and it has not done so yet.
 assert.equal(overlay.bounds.x,from.x);
 // Without the helper the pet still follows.
 together=false;await step(20);
 assert.equal(overlay.bounds.x,from.x+70);
 together=true;await step(10);
 await call(overlay,'drag-end',{released:true});
 together=false;
 assert.equal(overlay.bounds.x,from.x+80);
 await until(()=>stored().settings.x===from.x+80);
 cursor={x:5000,y:5000};
});

test('a card that reports a pixel more than it was given still moves with the pet, and is not resized again',async()=>{
 const report=Window.prototype.getBounds;
 let resizes=0;
 let extra=1;
 card.getBounds=()=>{const b=report.call(card);return {...b,width:b.width+extra,height:b.height+extra};};
 card.setBounds=(next:any)=>{resizes++;Window.prototype.setBounds.call(card,next);};
 const show=(height:number)=>call(card,'card-layout',{visible:true,width:350,height,radius:32});
 try{
  await show(80);assert.equal(card.visible,true);
  await show(80);assert.equal(resizes,1);
  const from={...overlay.bounds};
  cursor={x:from.x+10,y:from.y+10};
  together=true;grouped.length=0;
  await call(overlay,'drag-start',{x:10,y:10});
  cursor={x:cursor.x-30,y:cursor.y};await until(()=>grouped.length);
  assert.deepEqual(grouped[0].map(m=>m.prefix),['win','card']);
  // Resized halfway: moved one by one, so the glass must forget where the helper was taking them.
  settled=0;extra=9;cursor={x:cursor.x-20,y:cursor.y};
  await until(()=>overlay.bounds.x===from.x-50);assert.equal(settled,1);
  extra=1;
  await call(overlay,'drag-end',{released:true});
  resizes=0;await show(120);assert.ok(resizes>0);assert.equal(card.bounds.height,120);
 }finally{
  together=false;cursor={x:5000,y:5000};
  delete card.getBounds;delete card.setBounds;
  await call(card,'card-layout',{visible:false});
 }
});

test('the menu opens at the pointer, and the card window never shows content that belongs to its other place',async()=>{
 const activity={visible:true,width:350,height:80,radius:32,menu:false},menu={visible:true,width:208,height:127,radius:16,menu:true};
 await call(card,'card-layout',activity);
 const home={...card.bounds};
 cursor={x:overlay.bounds.x+40,y:overlay.bounds.y+60};
 try{
  await call(overlay,'menu');
  // The activity must not flash at the pointer, nor the menu above the pet.
  assert.equal(card.visible,false);
  await call(card,'card-layout',{...activity,height:90});assert.equal(card.visible,false);
  await call(card,'card-layout',menu);
  assert.equal(card.visible,true);
  assert.deepEqual([card.bounds.x+10,card.bounds.y+8],[cursor.x,cursor.y]);
  await call(card,'menu-close');assert.equal(card.visible,false);
  await call(card,'card-layout',activity);
  assert.equal(card.visible,true);assert.deepEqual(card.bounds,home);
  // Asked for with the keyboard, the pointer says nothing about where it belongs.
  cursor={x:5000,y:5000};
  await call(overlay,'menu');await call(card,'card-layout',menu);
  assert.ok(card.bounds.x>=overlay.bounds.x&&card.bounds.x<=overlay.bounds.x+overlay.bounds.width);
 }finally{
  cursor={x:5000,y:5000};
  await call(card,'menu-close');await call(card,'card-layout',{visible:false});
 }
});

test('closing the focused card only dismisses it, and locking survives a destroyed window',async()=>{
 await call(card,'card-layout',{visible:true,width:300,height:60,radius:20});
 await call(card,'menu',{open:true});assert.equal((await frame(card)).menuOpen,true);
 take(card);card.close();
 assert.equal(card.destroyed,false);assert.equal((await frame(card)).menuOpen,false);
 assert.ok(take(card).some(m=>m[0]==='pet:outside'));
 powerMonitor.emit('lock-screen');assert.equal(overlay.visible,false);
 powerMonitor.emit('unlock-screen');assert.equal(overlay.visible,true);assert.equal(card.visible,true);
});

test('a composer restored after a lock is told so, and can name its conversation again',async()=>{
 await call(overlay,'chat');const mini=minis().at(-1)!;await call(mini,'mini-ready');take(mini);
 powerMonitor.emit('lock-screen');assert.equal(mini.visible,false);
 powerMonitor.emit('unlock-screen');assert.equal(mini.visible,true);
 assert.ok(take(mini).some(m=>m[0]==='pet:visibility'&&m[1]===true));
 await call(mini,'mini-close');
});

test('a card renderer that crashes twice is reported until it answers again',async()=>{
 reloads=0;card.webContents.emit('render-process-gone');assert.equal(reloads,1);
 card.webContents.emit('render-process-gone');assert.equal(reloads,1);
 assert.deepEqual((({ok,code})=>({ok,code}))((await frame(card)).health.card),{ok:false,code:'renderer-crashed'});
 await call(card,'card-layout',{visible:false});
 assert.equal((await frame(card)).health.card.ok,true);
});

test('only a launch by hand shows a hidden pet, and that choice is saved',async()=>{
 await call(overlay,'hide');
 for(const launch of [{managed:true},null,undefined])app.emit('second-instance',{},[],'',launch);
 assert.equal(overlay.visible,false);
 app.emit('second-instance',{},[],'',{managed:false});
 assert.equal(overlay.visible,true);assert.equal((await frame(overlay)).state.settings.visible,true);
 await call(overlay,'hide');await until(()=>stored().settings.visible===false);
 inbox({event:'open'});
 await until(()=>overlay.visible&&stored().settings.visible===true);
});

test('windows return after a capture whose acknowledgement could not be written',async()=>{
 fs.mkdirSync(path.join(data,'capture-ack.json'),{recursive:true});
 inbox({event:'capture',id:'x',seconds:1});
 await until(()=>!overlay.visible);
 await until(()=>overlay.visible);
 assert.equal((await frame(overlay)).health.capture.ok,false);
});

test('glass follows the Windows transparency setting while running',async()=>{
 await call(overlay,'glass-rects',{rects:[{id:'a',x:0,y:0,width:10,height:10}]});
 glass.length=0;nativeTheme.emit('updated');assert.deepEqual(glass,[]);
 glassAllowed=false;nativeTheme.emit('updated');
 assert.deepEqual(glass,['hide:win','hide:card','hide:mini']);
 glassAllowed=true;glass.length=0;nativeTheme.emit('updated');
 assert.ok((glass as string[]).includes('sync:win'));
});

test('only the pet dialog can approve a source directory, and an unclear answer is a no',async()=>{
 process.env.GEMINI_PET_HOST_PID=String(process.pid);
 try{
  const shown:any[]=[];let answer:any={response:1};
  (electron.dialog as any).showMessageBox=async(...args:any[])=>{shown.push(args.at(-1));return answer;};
  const ask=async(n:number,extra={})=>{
   const id=cid(n),file=path.join(data,'command-results',id+'.json');
   inbox({event:'confirm-source-dir',id,pid:process.pid,hostPid:process.pid,at:Date.now(),expires:Date.now()+30000,sourceDir:'C:\\work\\pet',...extra});
   await until(()=>fs.existsSync(file));return JSON.parse(fs.readFileSync(file,'utf8'));
  };
  assert.deepEqual((await ask(901)).result,{accepted:true});
  assert.ok(shown[0].detail.includes('C:\\work\\pet'));assert.equal(shown[0].defaultId,0);assert.equal(shown[0].cancelId,0);
  answer={response:0};assert.deepEqual((await ask(902)).result,{accepted:false});
  answer=Promise.reject(Error('no window'));answer.catch(()=>{});assert.equal((await ask(903)).ok,false);
  const count=shown.length;
  assert.equal((await ask(904,{expires:Date.now()-1})).ok,false);
  // Pages reach the pet through ops only.
  inbox({op:'confirm-source-dir',id:cid(905),payload:{pid:process.pid,hostPid:process.pid,sourceDir:'C:\\x'},expires:Date.now()+30000});
  inbox({event:'confirm-source-dir',id:cid(906),pid:process.pid,hostPid:1,expires:Date.now()+30000,sourceDir:'C:\\x'});
  await until(()=>!fs.readdirSync(path.join(data,'inbox')).length);await wait(20);
  assert.equal(shown.length,count);
  assert.ok(![905,906].some(n=>fs.existsSync(path.join(data,'command-results',cid(n)+'.json'))));
 }finally{delete process.env.GEMINI_PET_HOST_PID;}
});

test('a host request nobody answers is withdrawn, and the fallback refuses network paths',async()=>{
 await call(overlay,'settings');const settings=windows.at(-1);
 process.env.GEMINI_PET_HOST_PID=String(process.pid);
 try{
  const pending=call(settings,'host-status');const dir=path.join(data,'host-control');
  await until(()=>fs.readdirSync(dir).length===1);
  assert.equal((await pending).managed,false);assert.deepEqual(fs.readdirSync(dir),[]);
 }finally{delete process.env.GEMINI_PET_HOST_PID;}
 assert.match((await call(settings,'set-source-dir',{sourceDir:'\\\\server\\share'})).error,/網路或裝置/);
});

test('a repeated renderer crash is recorded as a failure, and quitting still saves the last typed chat text',async()=>{
 await call(overlay,'companion-open');const chat=windows.at(-1);await until(()=>chat.visible);
 const id=await call(chat,'companion-new');
 const exitCode=process.exitCode;
 overlay.webContents.emit('render-process-gone');overlay.webContents.emit('render-process-gone');
 app.emit('before-quit');process.exitCode=exitCode;
 await call(chat,'companion-draft',{id,text:'typed while closing'});await call(chat,'companion-new');
 const saved=JSON.parse(fs.readFileSync(path.join(data,'companion','settings-and-drafts.json'),'utf8')).slots;
 assert.equal(saved.length,1);assert.equal(saved[0].draft,'typed while closing');
 const {pid,stoppedPid,exitCode:recorded}=JSON.parse(fs.readFileSync(path.join(data,'runtime.json'),'utf8'));
 assert.deepEqual({pid,stoppedPid,recorded},{pid:null,stoppedPid:process.pid,recorded:1});
});
