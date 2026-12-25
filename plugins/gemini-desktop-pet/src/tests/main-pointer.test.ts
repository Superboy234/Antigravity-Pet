import assert from 'node:assert/strict';
import test from 'node:test';
import {FAR_MS,NEAR_MS,hoverSample,pointerSampler} from '../pointer-sampling';

test('the sampling delay follows the distance to the nearest hit region',()=>{
 const rects=[{x:0,y:0,width:10,height:10},{x:500,y:0,width:10,height:10}];
 assert.deepEqual(hoverSample(rects,10,10),{inside:true,delay:NEAR_MS});
 assert.deepEqual(hoverSample(rects,11,10),{inside:false,delay:NEAR_MS});
 assert.deepEqual(hoverSample(rects,270,5),{inside:false,delay:NEAR_MS});
 assert.deepEqual(hoverSample(rects,255,300),{inside:false,delay:FAR_MS});
 assert.deepEqual(hoverSample([],0,0),{inside:false,delay:FAR_MS});
});

function sampler(){
 const log:string[]=[],state={alive:true,inside:false,delay:FAR_MS};
 const run=pointerSampler({alive:()=>state.alive,hover:()=>{log.push('hover');return {inside:state.inside,delay:state.delay};},
  proximity:inside=>log.push('near:'+inside),drag:()=>log.push('drag'),dragInterval:()=>8});
 return {run,state,take:()=>log.splice(0)};
}

test('hovering samples at the delay each sample asks for and reports only changes',t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const {run,state,take}=sampler();
 run.setMode('hover');assert.deepEqual(take(),['hover']);
 t.mock.timers.tick(FAR_MS-1);assert.deepEqual(take(),[]);
 state.inside=true;state.delay=NEAR_MS;
 t.mock.timers.tick(1);assert.deepEqual(take(),['hover','near:true']);
 t.mock.timers.tick(NEAR_MS);assert.deepEqual(take(),['hover']);
 // Already sampling fast: a refresh adds nothing. A distant pointer is looked at again at once.
 run.setMode('hover');assert.deepEqual(take(),[]);
 state.delay=FAR_MS;t.mock.timers.tick(NEAR_MS);take();
 run.setMode('hover');assert.deepEqual(take(),['hover']);
 t.mock.timers.tick(FAR_MS);assert.deepEqual(take(),['hover']);
 run.setMode('off');assert.deepEqual(take(),['near:false']);
 t.mock.timers.tick(1000);assert.deepEqual(take(),[]);
});

test('dragging replaces hover sampling, and a lost window or a stop ends it',t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const {run,state,take}=sampler();
 run.setMode('hover');run.setMode('drag');take();assert.equal(run.mode,'drag');
 t.mock.timers.tick(24);assert.deepEqual(take(),['drag','drag','drag']);
 run.stop();t.mock.timers.tick(1000);assert.deepEqual(take(),[]);
 run.setMode('hover');take();state.alive=false;
 t.mock.timers.tick(1000);assert.deepEqual(take(),[]);
});
