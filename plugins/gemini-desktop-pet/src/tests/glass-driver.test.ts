import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {spawn} from 'node:child_process';
import Module from 'node:module';
import type {DcompGlassManager as Manager,GlassRectInput,SpawnHelper} from '../dcomp-glass';

// Electron's DIP to pixel mapping returns the enclosing physical rect.
let scale=1;
const screen={
 getDisplayMatching:()=>({scaleFactor:scale}),
 dipToScreenRect:(_win:unknown,r:Electron.Rectangle)=>{
  const x=Math.floor(r.x*scale),y=Math.floor(r.y*scale);
  return {x,y,width:Math.ceil((r.x+r.width)*scale)-x,height:Math.ceil((r.y+r.height)*scale)-y};
 },
};
const loader=Module as unknown as {_load:(request:string,...rest:unknown[])=>unknown};
const load=loader._load;
loader._load=function(request,...rest){return request==='electron'?{screen}:load.call(this,request,...rest);};
const {DcompGlassManager}=require('../dcomp-glass') as typeof import('../dcomp-glass');
loader._load=load;

class FakeHelper extends EventEmitter {
 lines:string[]=[];
 exitCode:number|null=null;
 signalCode=null;
 stdout=new EventEmitter();
 stdin=Object.assign(new EventEmitter(),{writable:true,destroyed:false,write:(s:string)=>{this.lines.push(s.trim());return true;},end:()=>{}});
 ready(){this.stdout.emit('data',Buffer.from('READY\r\n'));}
 die(code=1){this.exitCode=code;this.emit('exit',code,null);}
 kill(){this.exitCode=1;return true;}
 take(){return this.lines.splice(0);}
}
class FakeWindow {
 destroyed=false;visible=true;
 constructor(public hwnd=9,public x=0,public y=0){}
 isDestroyed(){return this.destroyed;}
 isVisible(){return this.visible;}
 getBounds(){return {x:this.x,y:this.y,width:600,height:780};}
 getNativeWindowHandle(){const b=Buffer.alloc(8);b.writeUInt32LE(this.hwnd);return b;}
}
const asWin=(w:FakeWindow)=>w as unknown as Electron.BrowserWindow;
const rect=(id:string,over:Partial<GlassRectInput>={}):GlassRectInput=>({id,x:0,y:0,width:40,height:40,radius:20,...over});
function setup(t:TestContext,onSpawn?:(h:FakeHelper)=>void){
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1_000_000});
 scale=1;
 const helpers:FakeHelper[]=[];
 const spawnHelper=(()=>{const h=new FakeHelper();helpers.push(h);onSpawn?.(h);return h;}) as unknown as SpawnHelper;
 const glass=new DcompGlassManager(process.execPath,spawnHelper);
 t.after(()=>glass.dispose());
 return {glass,helpers,tick:(ms:number)=>t.mock.timers.tick(ms)};
}
const peek=(glass:Manager)=>glass as unknown as {ownerWindows:Map<string,unknown>};
const win32={skip:process.platform!=='win32'};

test('glass driver sends SET once, atomic moves, and nothing for unchanged geometry',win32,t=>{
 const {glass,helpers}=setup(t),win=new FakeWindow();
 assert.equal(glass.start(),true);
 helpers[0].ready();
 glass.syncWindow('win',asWin(win),[rect('a')],12);
 glass.syncWindow('win',asWin(win),[rect('a')],12);
 assert.deepEqual(helpers[0].take(),['SET win:a 9 0 0 40 40 20 12 1']);
 win.x=7;win.y=-3;
 assert.equal(glass.moveWindow('win',asWin(win)),true);
 glass.syncWindow('win',asWin(win),[rect('a')],12);
 assert.deepEqual(helpers[0].take(),['MOVE_PREFIX win: 7 -3']);
 glass.syncWindow('win',asWin(win),[rect('b')],12);
 assert.deepEqual(helpers[0].take(),['SET win:b 9 7 -3 40 40 20 12 1','HIDE win:a']);
 glass.hidePrefix('win');glass.removePrefix('win');
 assert.deepEqual(helpers[0].take(),['HIDE_PREFIX win:','REMOVE_PREFIX win:']);
});

test('a drag moves the windows with their glass in one command, and follow-up events add nothing',win32,t=>{
 const {glass,helpers}=setup(t),win=new FakeWindow(9,100,100),card=new FakeWindow(8,120,20);
 const drag=(x:number,y:number)=>glass.moveTogether([{prefix:'win',win:asWin(win),x,y},{prefix:'card',win:asWin(card),x:x+20,y:y-80}]);
 glass.start();
 // Before READY there is nobody to move them.
 assert.equal(drag(101,100),false);
 helpers[0].ready();
 scale=1.5;
 glass.syncWindow('win',asWin(win),[rect('a')],12);
 helpers[0].take();
 assert.equal(drag(110,104),true);
 // The card shows no glass right now, and still has to come along.
 assert.deepEqual(helpers[0].take(),['MOVE_GROUP win: 9 165 156 15 6 card: 8 195 36 0 0']);
 // The windows have not arrived yet: neither their position nor a new rect may pull the glass back.
 assert.equal(glass.moveWindow('win',asWin(win)),true);
 assert.equal(drag(110,104),true);
 glass.syncWindow('win',asWin(win),[rect('a')],12);
 assert.deepEqual(helpers[0].take(),[]);
 win.x=110;win.y=104;card.x=130;card.y=24;
 glass.settle();
 glass.syncWindow('win',asWin(win),[rect('a')],12);
 assert.deepEqual(helpers[0].take(),[]);
});

test('a helper that stops confirming, dies or meets another DPI gives the drag back',win32,t=>{
 const {glass,helpers,tick}=setup(t),win=new FakeWindow();
 let x=0;
 const drag=()=>glass.moveTogether([{prefix:'win',win:asWin(win),x:++x,y:0}]);
 glass.syncWindow('win',asWin(win),[rect('a')],12);helpers[0].ready();
 assert.equal(drag(),true);
 tick(200);assert.equal(drag(),true);
 tick(51);assert.equal(drag(),false);
 helpers[0].stdout.emit('data',Buffer.from('MOVED\r\n'));
 assert.equal(drag(),true);
 scale=1.25;assert.equal(drag(),false);
 scale=1;helpers[0].die();assert.equal(drag(),false);
 // Handed back, positions come from the window again.
 win.x=50;tick(250);helpers[1].ready();
 glass.syncWindow('win',asWin(win),[rect('a')],12);
 assert.equal(helpers[1].take().at(-1),'SET win:a 9 50 0 40 40 20 12 1');
});

test('glass changes made before READY collapse into one SET per visible key',win32,t=>{
 const {glass,helpers}=setup(t),win=new FakeWindow();
 glass.syncWindow('win',asWin(win),[rect('a'),rect('gone')],12);
 glass.syncWindow('win',asWin(win),[rect('a')],12);
 win.x=5;
 assert.equal(glass.moveWindow('win',asWin(win)),true);
 assert.deepEqual(helpers[0].take(),[]);
 helpers[0].ready();
 assert.deepEqual(helpers[0].take(),['SET win:a 9 5 0 40 40 20 12 1']);
});

test('a helper that always dies is respawned with backoff however often geometry changes',win32,t=>{
 const {glass,helpers,tick}=setup(t,h=>queueMicrotask(()=>h.die(11))),win=new FakeWindow();
 return (async()=>{
  glass.start();
  for(let i=0;i<300;i++){
   await Promise.resolve();
   win.x++;
   if(!glass.moveWindow('win',asWin(win)))glass.syncWindow('win',asWin(win),[rect('a')]);
   tick(16);
  }
  assert.equal(helpers.length,3);
 })();
});

test('asynchronous and synchronous spawn failures share the same backoff',win32,t=>{
 const {glass,helpers,tick}=setup(t),win=new FakeWindow();
 glass.syncWindow('win',asWin(win),[rect('a')]);
 helpers[0].emit('error',Error('ENOENT'));
 assert.equal(glass.start(),false);
 tick(249);assert.equal(helpers.length,1);
 tick(1);assert.equal(helpers.length,2);
 let calls=0;
 const throwing=new DcompGlassManager(process.execPath,()=>{calls++;throw Error('UNKNOWN');});
 for(let i=0;i<10;i++){win.x++;throwing.syncWindow('win',asWin(win),[rect('a')]);}
 throwing.dispose();
 assert.equal(calls,1);
});

test('visible glass survives repeated idle crashes, including moves made while the helper is down',win32,t=>{
 const {glass,helpers,tick}=setup(t),win=new FakeWindow();
 glass.start();helpers[0].ready();
 glass.syncWindow('win',asWin(win),[rect('a')],12);
 for(const delay of [250,1000,4000]){
  helpers.at(-1)!.die();
  win.x++;
  if(!glass.moveWindow('win',asWin(win)))glass.syncWindow('win',asWin(win),[rect('a')],12);
  tick(delay);
  const next=helpers.at(-1)!;
  next.ready();
  assert.deepEqual(next.take(),[`SET win:a 9 ${win.x} 0 40 40 20 12 1`]);
 }
 assert.equal(helpers.length,4);
 // A long healthy run resets the backoff.
 tick(30000);helpers[3].die();tick(250);
 assert.equal(helpers.length,5);
});

test('no respawn while nothing is visible or after dispose',win32,t=>{
 const {glass,helpers,tick}=setup(t),win=new FakeWindow();
 glass.syncWindow('win',asWin(win),[rect('a')]);helpers[0].ready();
 glass.hidePrefix('win');helpers[0].die();tick(100000);
 assert.equal(helpers.length,1);
 glass.syncWindow('win',asWin(win),[rect('a')]);
 assert.equal(helpers.length,2);
 helpers[1].die();glass.dispose();tick(100000);
 assert.equal(helpers.length,2);
});

test('writing to a helper that just died raises no uncaught pipe error',win32,async()=>{
 scale=1;
 let child:ReturnType<typeof spawn>|undefined;
 const glass=new DcompGlassManager(process.execPath,(_exe,_args,options)=>
  child=spawn(process.execPath,['-e','console.log("READY");process.stdin.resume();setTimeout(()=>{},20000)'],options));
 const uncaught:unknown[]=[],record=(error:unknown)=>{uncaught.push(error);};
 const win=new FakeWindow();
 glass.syncWindow('win',asWin(win),[rect('a')]);
 await once(child!.stdout!,'data');
 process.on('uncaughtException',record);
 try{
  const exited=once(child!,'exit');
  child!.kill();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250);
  win.x=1;
  assert.equal(glass.moveWindow('win',asWin(win)),true);
  await exited;
  await new Promise(resolve=>setTimeout(resolve,50));
 }finally{process.off('uncaughtException',record);glass.dispose();}
 assert.deepEqual(uncaught,[]);
});

test('helper presence is checked once, not on every drag sample',win32,t=>{
 const fs=require('node:fs') as typeof import('node:fs');
 const exists=t.mock.method(fs,'existsSync');
 const {glass,helpers}=setup(t),win=new FakeWindow();
 glass.start();helpers[0].ready();
 glass.syncWindow('win',asWin(win),[rect('a')]);
 for(let i=0;i<100;i++){win.x++;glass.moveWindow('win',asWin(win));}
 assert.equal(glass.supported,true);
 assert.equal(exists.mock.callCount(),1);
});

test('closed windows are released while live owners still answer RAISE',win32,t=>{
 const {glass,helpers}=setup(t),live=new FakeWindow(1);
 let raised=0;
 Object.assign(live,{setAlwaysOnTop(){},moveTop(){raised++;}});
 glass.start();helpers[0].ready();
 glass.syncWindow('win',asWin(live),[rect('a')]);
 for(let i=0;i<20;i++){
  const mini=new FakeWindow(100+i);
  glass.syncWindow('mini',asWin(mini),[rect('mini')]);
  mini.destroyed=true;
  glass.removePrefix('mini');
 }
 assert.deepEqual([...peek(glass).ownerWindows.keys()],['1']);
 helpers[0].stdout.emit('data',Buffer.from('RAISE win:a 1\n'));
 assert.equal(raised,1);
});

test('departed rows are reused when they scroll back and the oldest slots are destroyed',win32,t=>{
 const {glass,helpers}=setup(t),win=new FakeWindow(),slots=new Set<string>();
 let peak=0;
 const apply=()=>{for(const line of helpers[0].take()){
  const [op,key]=line.split(' ');
  if(op==='SET')slots.add(key);else if(op==='REMOVE')slots.delete(key);
  peak=Math.max(peak,slots.size);
 }};
 glass.start();helpers[0].ready();
 const fixed=['notice-count-pill','notice-clear-pill'];
 const page=(from:number)=>glass.syncWindow('card',asWin(win),[...fixed,...Array.from({length:10},(_,i)=>`notice-${from+i}`)].map(id=>rect(id)));
 page(0);page(1);
 const scrolled=helpers[0].lines.slice();
 assert.ok(scrolled.includes('HIDE card:notice-0')&&!scrolled.some(l=>l.startsWith('REMOVE')));
 apply();
 for(let i=2;i<200;i++){page(i);apply();if(i%25===0)glass.hidePrefix('card');}
 for(let i=0;i<100;i++){glass.syncWindow('card',asWin(win),[rect(`activity-row-${i}`)]);apply();}
 assert.ok(slots.size<=32+fixed.length,String(slots.size));
 assert.ok(peak<=32+16+fixed.length,String(peak));
 assert.ok(fixed.every(id=>slots.has(`card:${id}`))&&slots.has('card:activity-row-99'));
});

test('two waits of one conversation get separate glass keys within the length limit',win32,t=>{
 const {glass,helpers}=setup(t),win=new FakeWindow(),cid='3f0c1a52-7f6e-4a10-9d55-0c4f6f0e8b21';
 glass.start();helpers[0].ready();
 const rows=[1766450000000,1766450000001].map(at=>rect(`notice-native-wait:${cid}:${at}`));
 glass.syncWindow('card',asWin(win),rows);
 const keys=helpers[0].take().map(l=>l.split(' ')[1]);
 assert.equal(new Set(keys).size,2);
 assert.ok(keys.every(k=>k.length<=48+'card:'.length));
 glass.syncWindow('card',asWin(win),rows);
 assert.deepEqual(helpers[0].take(),[]);
});

test('glass edges land on the nearest physical pixel at 100, 125, 150 and 200 percent',win32,t=>{
 const {glass,helpers}=setup(t);
 glass.start();helpers[0].ready();
 let seed=7;
 const random=()=>(seed=seed*48271%2147483647)/2147483647;
 for(const s of [1,1.25,1.5,2]){
  scale=s;
  for(let i=0;i<500;i++){
   const win=new FakeWindow(9,Math.floor(random()*3000)-1000,Math.floor(random()*2000)-500);
   const css=rect('a',{x:random()*300,y:random()*300,width:5+random()*400,height:5+random()*200,radius:18});
   glass.syncWindow('win',asWin(win),[css]);
   const [x,y,w,h]=helpers[0].take().at(-1)!.split(' ').slice(3,7).map(Number);
   const origin={x:Math.floor(win.x*s),y:Math.floor(win.y*s)};
   for(const [edge,ideal] of [[x,origin.x+css.x*s],[y,origin.y+css.y*s],[x+w,origin.x+(css.x+css.width)*s],[y+h,origin.y+(css.y+css.height)*s]])
    assert.ok(Math.abs(edge-ideal)<=.5+1e-6,`${s}: ${edge} vs ${ideal}`);
   // A drag followed by a full sync must agree, otherwise the panel would jump when the drag ends.
   win.x+=13;win.y-=7;
   assert.equal(glass.moveWindow('win',asWin(win)),true);
   glass.syncWindow('win',asWin(win),[css]);
   assert.ok(helpers[0].take().every(l=>l.startsWith('MOVE_PREFIX')));
  }
 }
});
