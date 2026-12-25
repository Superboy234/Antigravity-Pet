import assert from 'node:assert/strict';
import test from 'node:test';
import {startShimmer} from '../shimmer';

test('the shimmer paints about thirty times a second during its sweep, rests in between and stops for good',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let clock=0;const seen:string[]=[];let removed=0;
 const run=(ms:number)=>{for(let i=0;i<ms;i++){clock++;t.mock.timers.tick(1);}};
 const stop=startShimmer({setProperty:(_,value)=>{seen.push(value!);},removeProperty:()=>{removed++;return '';}},()=>clock);
 run(1400);
 assert.equal(seen[0],'160.0%');
 assert.ok(seen.length>30&&seen.length<=40,String(seen.length));
 assert.ok(seen.every((v,i)=>!i||parseFloat(v)<=parseFloat(seen[i-1])));
 assert.equal(removed,1);
 const swept=seen.length;
 run(1300);assert.equal(seen.length,swept);
 run(300);assert.ok(seen.length>swept);
 stop();const stopped=seen.length;
 run(6000);assert.equal(seen.length,stopped);
});
