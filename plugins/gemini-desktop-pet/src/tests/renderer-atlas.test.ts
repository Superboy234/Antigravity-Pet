import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {AtlasStore} from '../atlas-store';
import {MaskBuilder,actionAtlases,maskAtlasOrder,maskGrid,paintInterval,paintTimer,playableAction,referencedFrames,silhouetteRows,unmeasuredMask} from '../character-render';
import type {Character} from '../core';

const c=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../assets/character.json'),'utf8')) as Character;
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
const atlasOf=(id:string)=>actionAtlases(c,c.actions[id])[0];

test('a transient atlas failure recovers by itself, shares one load and never reports',async()=>{
  const waits:number[]=[],attempts:number[]=[];
  const store=new AtlasStore(async(_,attempt)=>{attempts.push(attempt);if(attempt<2)throw Error('404');return 'image';},[1000,3000,10000],async ms=>{waits.push(ms);});
  const [first,second]=await Promise.all([store.load(0),store.load(0)]);
  assert.deepEqual([first,second],['image','image']);
  assert.deepEqual(attempts,[0,1,2]);
  assert.deepEqual(waits,[1000,3000]);
  assert.equal(store.image(0),'image');
  assert.equal(store.failed(0),false);
});

test('retries are bounded, one bad atlas leaves the others usable, and a later load starts over',async()=>{
  let broken=true,calls=0;
  const store=new AtlasStore(async i=>{if(i===1){calls++;if(broken)throw Error('404');}return i;},[1,1],async()=>{});
  await assert.rejects(store.load(1),/404/);
  assert.equal(calls,3);
  assert.equal(store.failed(1),true);
  assert.equal(await store.load(2),2);
  broken=false;
  assert.equal(await store.load(1),1);
  assert.equal(store.failed(1),false);
});

test('switching characters stops the retries of the previous one',async()=>{
  let calls=0,resume=()=>{};
  const store=new AtlasStore(async()=>{calls++;throw Error('404');},[1,1,1],()=>new Promise<void>(resolve=>{resume=resolve;}));
  const loading=store.load(0);
  await flush();
  store.dispose();
  resume();
  await assert.rejects(loading);
  assert.equal(calls,1);
});

test('first paint needs only the atlas of the current action',()=>{
  const ready=new Set<number>(),failed=new Set<number>();
  const atlases={image:(i:number)=>ready.has(i)||undefined,failed:(i:number)=>failed.has(i)};
  assert.deepEqual(playableAction(c,'idle',atlases),{load:[atlasOf('idle')],substituted:false});
  ready.add(atlasOf('idle'));
  assert.equal(playableAction(c,'idle',atlases).action,c.actions.idle);
  // Hold the last frame while the new atlas loads; fall back only once it has failed for good.
  assert.deepEqual(playableAction(c,'working',atlases),{load:[atlasOf('working')],substituted:false});
  failed.add(atlasOf('working'));
  assert.deepEqual(playableAction(c,'working',atlases),{action:c.actions[c.fallback],load:[],substituted:true});
  ready.clear();failed.add(atlasOf('idle'));
  assert.deepEqual(playableAction(c,'working',atlases),{load:[],substituted:true});
});

test('the mask pass starts with the visible action and still covers every referenced frame once',()=>{
  const order=maskAtlasOrder(c,'working');
  assert.equal(order[0].atlas,atlasOf('working'));
  assert.equal(order[1].atlas,atlasOf(c.fallback));
  assert.equal(order.length,11);
  assert.deepEqual(order.flatMap(o=>o.frames).sort((a,b)=>a-b),referencedFrames(c).sort((a,b)=>a-b));
});

test('the mask is a dilated union that does not depend on atlas order',()=>{
  const frame=(...cells:Array<[number,number,number]>)=>{
    const pixels=new Uint8ClampedArray(maskGrid*maskGrid*4);
    for(const [x,y,alpha] of cells)pixels[(y*maskGrid+x)*4+3]=alpha;
    return pixels;
  };
  const build=(frames:Uint8ClampedArray[])=>{const mask=new MaskBuilder();for(const f of frames)mask.add(f);return mask.finish();};
  const frames=[frame([10,10,255]),frame([20,30,255]),frame([5,30,10])];
  const mask=build(frames);
  assert.deepEqual(build([...frames].reverse()),mask);
  assert.deepEqual(mask.bounds,{x:5/40,y:10/40,width:16/40,height:21/40});
  // A faint pixel widens the bounds only; each solid cell gives five rows of five cells.
  assert.equal(mask.rows.length,10);
  assert.deepEqual(mask.rows[0],{x:8/40,y:8/40,width:5/40,height:1/40});
  assert.deepEqual(build([frame()]),{bounds:null,rows:[]});
});

test('until a matching mask exists the whole pet stays inside the window region',()=>{
  const whole=[{x:0,y:0,width:1,height:1}],rows=[{x:.2,y:.2,width:.1,height:.1}];
  assert.deepEqual(silhouetteRows(undefined,'a'),whole);
  assert.deepEqual(silhouetteRows({id:'b',bounds:null,rows},'a'),whole);
  assert.equal(silhouetteRows({id:'a',bounds:null,rows},'a'),rows);
  assert.deepEqual(silhouetteRows({id:'a',...unmeasuredMask},'a'),whole);
});

test('click squish paints on every vsync while normal frames keep their timer',()=>{
  const vsync=1000/60,paints=[0];
  while(paints.at(-1)!<260){
    const now=paints.at(-1)!,wait=paintTimer(true,Infinity,1)!;
    let at=(Math.floor((now+wait)/vsync+1e-6)+1)*vsync;
    while(at-now<paintInterval(false,true))at+=vsync;
    paints.push(at);
  }
  assert.ok(paints.length>=16,`${paints.length} paints`);
  assert.equal(paintInterval(false,false),1000/30);
  assert.equal(paintInterval(true,false),0);
  assert.equal(paintTimer(false,33.3,2),32);
  assert.equal(paintTimer(false,1,5),1);
  assert.equal(paintTimer(false,Infinity,0),undefined);
});
