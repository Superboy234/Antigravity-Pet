import test from 'node:test';
import assert from 'node:assert/strict';
import {activitySignature,expandTarget,listVisibleActivities,newWheelGesture,pruneDismissed,replyTarget,stepWheel,withDraft,type ActivityLike} from '../card-logic';

const act=(cid:string,extra:Partial<ActivityLike>={}):ActivityLike=>({cid,status:'working',...extra});

test('a dismissal hides an activity only until main stops listing it',()=>{
  const used=act('a',{status:'thinking',tool:'已執行命令',caption:'工具：run_command'});
  const other=act('b');
  let dismissed:Record<string,string>={a:activitySignature(used)};
  assert.equal(pruneDismissed(dismissed,[used,other]),dismissed);
  assert.deepEqual(listVisibleActivities([used,other],dismissed),[other]);
  dismissed=pruneDismissed(dismissed,[other]);
  assert.deepEqual(dismissed,{});
  assert.deepEqual(listVisibleActivities([used,other],dismissed),[used,other]);
});

test('questions sort first and bypass dismissal',()=>{
  const asked=act('b',{question:{id:'q'}});
  assert.deepEqual(listVisibleActivities([act('a'),asked],{b:activitySignature(asked)}).map(x=>x.cid),['b','a']);
});

test('a reply keeps its target unless it is gone or any question is pending',()=>{
  const a=act('a'),b=act('b');
  assert.equal(replyTarget([b,a],'a'),a);
  assert.equal(replyTarget([b],'a'),undefined);
  assert.equal(replyTarget([b],null),undefined);
  const asked=[act('b',{question:{id:'q'}}),a];
  assert.equal(replyTarget(asked,'a'),undefined);
  assert.equal(replyTarget(asked,'a',true),a);
});

test('drafts are kept per conversation and empty drafts are dropped',()=>{
  const drafts=withDraft(withDraft({},'a','one'),'b','two');
  assert.deepEqual(drafts,{a:'one',b:'two'});
  assert.deepEqual(withDraft(drafts,'a',''),{b:'two'});
  assert.equal(withDraft(drafts,'c',''),drafts);
});

test('expanding prefers activities and falls back to notices',()=>{
  assert.equal(expandTarget(2,3),'activities');
  assert.equal(expandTarget(1,3),'notices');
  assert.equal(expandTarget(1,0),undefined);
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
