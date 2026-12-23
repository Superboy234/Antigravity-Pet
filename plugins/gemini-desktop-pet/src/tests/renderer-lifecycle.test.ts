import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement,useState} from 'react';
import {renderToString} from 'react-dom/server';
import {IdleActionTimer,animationsHidden,useErrorBanner,type IdleActionOptions} from '../renderer-lifecycle';

test('error callbacks keep their identity across renders',()=>{
  const seen:Array<ReturnType<typeof useErrorBanner>>=[];
  function Probe(){
    const banner=useErrorBanner(),[renders,setRenders]=useState(0);
    seen.push(banner);
    if(renders===0)banner.onError(Error('壞掉了'));
    if(renders===1)banner.onError({});
    if(renders===2)banner.clear();
    if(renders<3)setRenders(renders+1);
    return null;
  }
  renderToString(createElement(Probe));
  assert.deepEqual(seen.map(s=>s.error),['','壞掉了','操作失敗','']);
  assert.equal(new Set(seen.map(s=>s.onError)).size,1);
  assert.equal(new Set(seen.map(s=>s.clear)).size,1);
});

const idle=(change:Partial<IdleActionOptions>={}):IdleActionOptions=>structuredClone({
  enabled:true,seconds:15,active:0,visible:true,character:{id:'a',actions:{wave:{}}},...change,
});

test('cloned state frames do not postpone idle actions',context=>{
  context.mock.timers.enable({apis:['setInterval']});
  const played:string[]=[],timer=new IdleActionTimer(id=>played.push(id),()=>false);
  for(let second=0;second<40;second+=2){timer.update(idle());context.mock.timers.tick(2000);}
  assert.deepEqual(played,['wave','wave']);
  // A re-import can keep the id while the actions change.
  timer.update(idle({character:{id:'a',actions:{look:{}}}}));
  context.mock.timers.tick(5000);
  assert.deepEqual(played,['wave','wave','look']);
  timer.stop();
  context.mock.timers.tick(60000);
  assert.equal(played.length,3);
});

test('idle actions stay off when disabled, busy, hidden or blocked by OS reduced motion',context=>{
  context.mock.timers.enable({apis:['setInterval']});
  let reduced=false;
  const played:string[]=[],timer=new IdleActionTimer(id=>played.push(id),()=>reduced);
  for(const change of [{enabled:false},{active:1},{blocked:true},{visible:false},{character:{id:'b',actions:{}}}]){
    timer.update(idle(change));
    context.mock.timers.tick(30000);
  }
  reduced=true;
  timer.update(idle());
  context.mock.timers.tick(30000);
  assert.deepEqual(played,[]);
  reduced=false;
  context.mock.timers.tick(15000);
  assert.deepEqual(played,['wave']);
});

test('only values that matter restart the idle countdown',context=>{
  context.mock.timers.enable({apis:['setInterval']});
  const plays=(change:Partial<IdleActionOptions>)=>{
    let count=0;
    const timer=new IdleActionTimer(()=>{count++;},()=>false);
    timer.update(idle());context.mock.timers.tick(10000);
    timer.update(idle(change));timer.update(idle({...change,blocked:false}));context.mock.timers.tick(6000);
    timer.stop();
    return count;
  };
  assert.equal(plays({}),1);
  assert.equal(plays({blocked:true}),1);
  for(const change of [{active:1},{visible:false},{enabled:false},{seconds:60}])assert.equal(plays(change),0);
});

test('card animations pause while hidden and default to running without events',()=>{
  assert.equal(animationsHidden(undefined,undefined),false);
  assert.equal(animationsHidden(undefined,true),false);
  assert.equal(animationsHidden(undefined,false),true);
  assert.equal(animationsHidden(false,true),true);
  // The show event can precede the state frame that carries the new setting.
  assert.equal(animationsHidden(true,false),false);
});
