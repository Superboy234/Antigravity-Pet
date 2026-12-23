import test from 'node:test';
import assert from 'node:assert/strict';
import {activitySignature,cardStack,dismissedAfter,frontActivity,listVisibleActivities,newWheelGesture,stepWheel,type ActivityLike} from '../card-logic';

const act=(cid:string,extra:Partial<ActivityLike>={}):ActivityLike=>({cid,status:'working',...extra});

test('a dismissal hides an activity only until main stops listing it',()=>{
  const used=act('a',{status:'thinking',tool:'已執行命令',caption:'工具：run_command'});
  const other=act('b');
  let dismissed:Record<string,string>={a:activitySignature(used)};
  assert.equal(dismissedAfter(dismissed,[used,other]),dismissed);
  assert.deepEqual(listVisibleActivities([used,other],dismissed),[other]);
  dismissed=dismissedAfter(dismissed,[other]);
  assert.deepEqual(dismissed,{});
  assert.deepEqual(listVisibleActivities([used,other],dismissed),[used,other]);
});

test('questions sort first and bypass dismissal',()=>{
  const asked=act('b',{question:{id:'q'}});
  assert.deepEqual(listVisibleActivities([act('a'),asked],{b:activitySignature(asked)}).map(x=>x.cid),['b','a']);
});

test('a reply keeps its card in front unless it is gone or any question is pending',()=>{
  const a=act('a'),b=act('b');
  assert.equal(frontActivity([b,a],'a'),a);
  assert.equal(frontActivity([b],'a'),b);
  assert.equal(frontActivity([b,a],null),b);
  const asked=[act('b',{question:{id:'q'}}),a];
  assert.equal(frontActivity(asked,'a'),asked[0]);
});

test('expanding prefers activities and falls back to notices',()=>{
  assert.equal(cardStack([act('a'),act('b')],[],3).expand,'stack');
  assert.equal(cardStack([act('a')],[],3).expand,'notifications');
  assert.equal(cardStack([act('a')],[],0).expand,'none');
});

test('wheel gesture expands and collapses at the threshold within its window',()=>{
  const g=newWheelGesture();
  assert.equal(stepWheel(g,20,1000,false,0),undefined);
  assert.equal(stepWheel(g,20,1050,false,0),'expand');
  assert.equal(stepWheel(g,-40,1100,true,0),'collapse');
  assert.equal(stepWheel(g,20,2000,false,0),undefined);
  assert.equal(stepWheel(g,20,2300,false,0),undefined);
});

test('a flick that scrolls back to the top does not collapse the list until a fresh gesture',()=>{
  const g=newWheelGesture();
  assert.equal(stepWheel(g,-20,1000,true,200),undefined);
  assert.equal(stepWheel(g,-20,1030,true,60),undefined);
  assert.equal(stepWheel(g,-40,1060,true,0),undefined);
  assert.equal(stepWheel(g,-40,1090,true,0),undefined);
  assert.equal(stepWheel(g,-40,1400,true,0),'collapse');
});
