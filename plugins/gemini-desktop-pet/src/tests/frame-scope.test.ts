import assert from 'node:assert/strict';
import test from 'node:test';
import {apply,initial} from '../core';
import {windowFrame} from '../frames';

const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002';
function fixture(){
 const state=initial();
 for(const [cid,id] of [[a,'done-a'],[b,'done-b']])apply(state,{version:1,cid,id,at:1000,event:'Stop',source:'hook',fullyIdle:true,title:'secret-'+id,public:'answer-'+id});
 const frame={common:{version:'1'},activity:{cid:a,question:'secret-question'},activities:[{cid:a,question:'secret-question'}],activityIndex:1,actionRequest:'action',receipt:{operationId:'secret-receipt'}};
 return {state,frame};
}

test('settings and companion windows receive no notices, titles, receipts or questions',()=>{
 const {state,frame}=fixture();
 const view=windowFrame(state,frame,{activity:false,mini:false,badgeOnly:false,miniTarget:a,miniDraft:'secret-draft',bubble:'secret-bubble',companion:{turns:1}});
 const {companion,...rest}=view;
 assert.deepEqual(companion,{turns:1});assert.ok(!/secret|answer-/.test(JSON.stringify(rest)));
 assert.deepEqual(rest.state.notices,[]);assert.deepEqual(rest.state.conversations,{});assert.equal(rest.activityIndex,0);
});

test('the mini window sees only its own conversation, receipt and draft',()=>{
 const {state,frame}=fixture();
 const view=windowFrame(state,frame,{activity:false,mini:true,badgeOnly:false,miniTarget:a,miniDraft:'draft'});
 assert.deepEqual(view.state.conversations,{[a]:{title:'secret-done-a',state:'done'}});
 assert.deepEqual(view.state.notices,[]);assert.equal(view.receipt,frame.receipt);assert.equal(view.miniDraft,'draft');
 assert.deepEqual(view.activities,[]);
});

test('a closed notification panel receives a count, an open one the complete list without answers',()=>{
 const {state,frame}=fixture(),scope={activity:true,mini:false};
 const badge=windowFrame(state,frame,{...scope,badgeOnly:true});
 assert.equal(badge.noticeCount,2);assert.deepEqual(badge.state.notices,[]);assert.equal(badge.activity,frame.activity);assert.equal(badge.receipt,undefined);
 const full=windowFrame(state,frame,{...scope,badgeOnly:false});
 assert.equal(full.state.notices.length,2);assert.ok(!('noticeCount' in full));
 assert.deepEqual(Object.keys(full.state.conversations[a]),['title','state']);
});
