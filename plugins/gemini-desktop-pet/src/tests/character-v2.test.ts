import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {Character,validateCharacter,ActionScheduler} from '../core';import {atlasImages,frameSource,referencedFrames,animationFrame,animationFrameTiming,AnimationClock} from '../character-render';
const pluginRoot=path.resolve(__dirname,'../..');
const c=JSON.parse(fs.readFileSync(path.join(pluginRoot,'assets/character.json'),'utf8')) as Character;
test('renderer timing wakes at the next authored boundary and sleeps on a static frame',()=>{
 const action={frames:[0,1,2],fps:12,loop:true,frameDurationsMs:[1000,80,120]};
 assert.deepEqual(animationFrameTiming(action,999),{frame:0,nextMs:1});
 assert.deepEqual(animationFrameTiming(action,1000),{frame:1,nextMs:80});
 assert.deepEqual(animationFrameTiming(action,1200),{frame:0,nextMs:1000});
 assert.deepEqual(animationFrameTiming({...action,loop:false},1080),{frame:2,nextMs:Infinity});
 assert.deepEqual(animationFrameTiming(action,1080,true),{frame:0,nextMs:Infinity});
 assert.deepEqual(animationFrameTiming({frames:[0,1,2],fps:10,loop:true},425),{frame:1,nextMs:75});
});
test('v2 declares all eleven actions with twelve authored frames each',()=>{
 validateCharacter(c);assert.equal(c.apiVersion,2);assert.equal(atlasImages(c).length,11);assert.equal(c.frameSources?.length,132);
 for(const id of ['idle','thinking','working','waiting','done','error','dragging','wave','celebrate','stretch','look']){assert.ok(c.actions[id]);assert.equal(c.actions[id].frames.length,12);assert.equal(c.actions[id].motion,undefined);assert.equal(c.actions[id].frameDurationsMs?.length,12);}
 for(const image of atlasImages(c)){const bytes=fs.readFileSync(path.join(pluginRoot,image));assert.equal(bytes.readUInt32BE(16),2048);assert.equal(bytes.readUInt32BE(20),1536);assert.equal(bytes[25],6);}
 assert.equal(referencedFrames(c).length,132);
});
test('v2 resolves frame index on the correct atlas, v1 frame layout stays compatible',()=>{
 assert.deepEqual(frameSource(c,20),{atlas:1,rect:[0,1024,512,512]});
 const old=JSON.parse(fs.readFileSync(path.join(pluginRoot,'assets/character-v1.json'),'utf8')) as Character;validateCharacter(old);assert.equal(atlasImages(old).length,1);assert.equal(frameSource(old,5).atlas,0);assert.deepEqual(frameSource(old,5).rect,old.rects![5]);
});
test('v2 rejects unknown atlas, crop escape, blink escape and asset path escape',()=>{
 const copy=()=>JSON.parse(JSON.stringify(c)) as Character;
 let x=copy();x.frameSources![0].atlas=99;assert.throws(()=>validateCharacter(x));
 x=copy();x.frameSources![0].rect=[1900,0,512,512];assert.throws(()=>validateCharacter(x));
 x=copy();x.actions.idle.blinkFrame=999;assert.throws(()=>validateCharacter(x));
 x=copy();x.atlases![0].image='assets/../../secret.png';assert.throws(()=>validateCharacter(x));
});
test('invalid rendering parameters cannot select a blank or unplayable character',()=>{
 const copy=()=>JSON.parse(JSON.stringify(c));
 for(const key of ['id','name','cellWidth','cellHeight']){
  const missing=copy();
  delete missing[key];
  assert.throws(()=>validateCharacter(missing));
 }
 const missingFps=copy();
 delete missingFps.actions.idle.fps;
 assert.throws(()=>validateCharacter(missingFps),/角色動作不合法/);
 assert.throws(()=>validateCharacter({...c,fallback:'toString'}),/缺少角色回退/);
});
test('authored special actions retain intended duration and waiting interrupts',()=>{
 const scheduler=new ActionScheduler(c);scheduler.playAction('wave',0);assert.equal(scheduler.resolve(2000),'wave');assert.equal(scheduler.resolve(c.actions.wave.durationMs!+1),'idle');scheduler.playAction('celebrate',3000);scheduler.setActivity('waiting');assert.equal(scheduler.resolve(3001),'waiting');
});
test('authored timing preserves holds, loops and reduced motion without synthetic transforms',()=>{
 const action={frames:[0,1,2],fps:12,loop:true,frameDurationsMs:[1000,80,120]};assert.equal(animationFrame(action,999),0);assert.equal(animationFrame(action,1001),1);assert.equal(animationFrame(action,1100),2);assert.equal(animationFrame(action,1200),0);assert.equal(animationFrame(action,1100,true),0);assert.equal(animationFrame({...action,loop:false},9999),2);
});

test('playback speed changes preserve phase and an explicit replay resets the same action',()=>{const clock=new AnimationClock(),action={frames:[0,1,2],fps:10,loop:true};assert.equal(clock.sample('wave:1',0),0);assert.equal(animationFrame(action,clock.sample('wave:1',100,1)),1);assert.equal(clock.sample('wave:1',200,.5),150);assert.equal(animationFrame(action,clock.sample('wave:1',300,1)),2);assert.equal(clock.sample('wave:2',310,1),0);});
test('special action timing follows playback speed, retimes remaining duration and allows an expired replay',()=>{const scheduler=new ActionScheduler(c,.5);scheduler.playAction('wave',0);const first=scheduler.current!.instance,total=c.actions.wave.durationMs!;assert.equal(scheduler.resolve(total+1),'wave');scheduler.setSpeed(1.5,total);const until=scheduler.current!.until;assert.equal(scheduler.resolve(until-1),'wave');assert.equal(scheduler.resolve(until+1),'idle');scheduler.playAction('wave',until+2);assert.notEqual(scheduler.current!.instance,first);const prior=scheduler.current!.until;scheduler.playAction('wave',prior+1);assert.equal(scheduler.current!.id,'wave');});
