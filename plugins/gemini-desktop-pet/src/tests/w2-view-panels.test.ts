import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {rowsKey} from '../card-logic';
import {CardView} from '../card-view';
import {CompanionView} from '../companion-view';
import type {Character} from '../core';
import {MiniView} from '../mini-view';
import {useSwipeDismiss} from '../notice-list';
import {hotActionNotes,transferRoom} from '../panel-logic';
import {characterMask} from '../pet-view';
import {mount,walk} from './w2-view-harness';

class FakeElement{closest(){return null;}}
let calls:Array<{op:string;payload:any}>=[];
let reply:(op:string)=>Promise<any>=async()=>undefined;
let listeners:Record<string,(value?:any)=>void>={};
let plan:(source:string,hasText:boolean)=>unknown=()=>undefined;
let report:(value:any)=>void=()=>{};
let frames=0;
const g=globalThis as any;
Object.assign(g,{
  window:g,Element:FakeElement,HTMLElement:FakeElement,HTMLTextAreaElement:class{},HTMLInputElement:class{},innerWidth:350,innerHeight:80,
  document:{documentElement:{dataset:{}},hidden:false,hasFocus:()=>false,addEventListener(){},removeEventListener(){}},
  addEventListener(){},removeEventListener(){},matchMedia:()=>({matches:false}),
  requestAnimationFrame:()=>++frames,cancelAnimationFrame(){},
  pet:{
    on:(name:string,fn:()=>void)=>{listeners[name]=fn;return ()=>{};},
    invoke:(op:string,payload:any)=>{calls.push({op,payload});return reply(op);},
    onFileTransfer:(decide:any,done:any)=>{plan=decide;report=done;return ()=>{};},
  },
});
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const withClass=(tree:any,name:string)=>walk(tree).filter(n=>String(n.props.className??'').split(' ').includes(name));
const labelled=(tree:any,label:string)=>walk(tree).filter(n=>n.props['aria-label']===label);

const item=(cid:string,extra:any={})=>({cid,status:'working',title:cid,caption:'處理中',...extra});
const ask=(cid:string,id:string)=>item(cid,{status:'waiting',question:{cid,id,question:`允許 ${id}？`,options:[{id:'deny',text:'拒絕'}]}});
const frame=(activities:any[])=>({activities,activity:activities[0],state:{settings:{},conversations:{},notices:[]}});
function card(data:any,answer:(op:string)=>Promise<any>=async()=>undefined){
  calls=[];reply=answer;
  const props=(d:any)=>({data:d,onError:()=>{}});
  const view=mount(CardView as any,props(data)) as any;
  return {flush:view.flush,unmount:view.unmount,send:(d:any)=>view.render(props(d))};
}
const rows=(tree:any)=>walk(withClass(tree,'activity-expanded-list')[0]??null).filter(n=>n.props.item);
const wheel=(tree:any,deltaY:number)=>tree.props.onWheel({deltaY,target:{}});
const layouts=()=>calls.filter(c=>c.op==='card-layout').length;

test('swapped rows are measured again under dcomp while cloned broadcasts are not',t=>{
  g.document.documentElement.dataset.material='dcomp';
  t.after(()=>{delete g.document.documentElement.dataset.material;});
  const view=card(frame([item('A'),item('B')]));
  wheel(view.flush(),40);
  view.flush();
  const count=(activities:any[])=>{const before=frames;view.send(frame(activities));return frames-before;};
  assert.equal(count([item('A'),item('B')]),0);
  assert.ok(count([item('B'),item('A')])>0);
  assert.equal(count([item('B'),item('A')]),0);
  assert.ok(count([item('B',{caption:'新的進度'}),item('A')])>0);
  view.unmount();
  const n=(id:string)=>({id,caption:id});
  assert.equal(rowsKey([],[n('1'),n('2')]),rowsKey([],[n('1'),n('2')]));
  assert.notEqual(rowsKey([],[n('1'),n('2')]),rowsKey([],[n('2'),n('1')]));
});

test('a failing card layout gets one delayed retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let broken=true;
  const answer=async(op:string)=>{if(op==='card-layout'&&broken)throw Error('IPC');};
  const pass=async(view:any,ms:number)=>{t.mock.timers.tick(ms);view.flush();await settle();view.flush();};
  const failing=card(frame([]),answer);
  await pass(failing,0);
  assert.equal(layouts(),1);
  await pass(failing,999);
  assert.equal(layouts(),1);
  await pass(failing,1);
  assert.equal(layouts(),2);
  await pass(failing,60000);
  assert.equal(layouts(),2,'the retry is bounded');
  failing.unmount();

  const recovering=card(frame([]),answer);
  await pass(recovering,0);
  broken=false;
  await pass(recovering,1000);
  await pass(recovering,60000);
  assert.equal(layouts(),2);
  recovering.unmount();

  broken=true;
  const closed=card(frame([]),answer);
  await pass(closed,0);
  closed.unmount();
  t.mock.timers.tick(60000);
  assert.equal(layouts(),1);
});

test('a pending question keeps its card and answer buttons in front instead of the list',()=>{
  const view=card(frame([item('A'),ask('P','q1'),ask('Q','q2')]));
  const inFront=(tree:any)=>[rows(tree).length,withClass(tree,'activity-options').length];
  wheel(view.flush(),40);
  assert.deepEqual(inFront(view.flush()),[0,1]);
  assert.equal(calls.filter(c=>c.op==='toggle-notifications').length,0);
  const open=view.send(frame([item('A'),item('B')]));
  assert.equal(rows(open).length,0,'the earlier wheel must not open the list later');
  wheel(open,-1);
  wheel(view.flush(),40);
  assert.equal(rows(view.flush()).length,2);
  // Replying works from a row, and a new question takes over with its buttons.
  rows(view.flush())[1].props.onOpenReply('B');
  assert.equal(withClass(view.flush(),'activity-reply-input').length,1);
  const asked=view.send(frame([item('A'),item('B'),ask('Q','q3')]));
  assert.deepEqual(inFront(asked),[0,1]);
  assert.equal(withClass(asked,'activity-reply-input').length,0);
  view.unmount();
});

const target={getBoundingClientRect:()=>({width:330}),setPointerCapture(){},hasPointerCapture:()=>false};
const pointer=(x:number,t:number)=>({pointerId:1,button:0,clientX:x,clientY:5,timeStamp:t,target:{},currentTarget:target}) as any;
function swipe(current:()=>any){
  current().onPointerDown(pointer(10,1));
  current().onPointerMove(pointer(150,50));
  current().onPointerMove(pointer(280,100));
  current().onPointerUp(pointer(280,110));
}

test('a front card that is still listed after its dismissal becomes visible again',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let dismissals=0;
  const hook=mount(useSwipeDismiss,{enabled:true,resetKey:'A',onDismiss:()=>{dismissals++;}});
  for(const expected of [1,2]){
    swipe(()=>hook.flush().handlers);
    assert.equal(hook.flush().exiting,true);
    t.mock.timers.tick(300);
    const {exiting,offset,style}=hook.flush();
    assert.deepEqual([dismissals,exiting,offset,style.opacity],[expected,false,0,undefined]);
  }
  hook.unmount();
});

function mini(extra:any={}){
  calls=[];listeners={};reply=async()=>undefined;
  const cid='11111111-1111-4111-8111-111111111111';
  const data=(more:any={})=>({
    miniOpen:true,miniTarget:cid,bridgeGeneration:1,layout:{area:{width:1280,height:720},scaleFactor:1},health:{bridge:{ok:true}},
    state:{settings:{sendKey:'enter'},conversations:{[cid]:{title:'週末行程',state:'done'}}},
    capabilities:{send:true,createWithoutProject:true,projectRouter:{},nativePlus:{file:true},fileTransfers:['drop']},...extra,...more,
  });
  const view=mount(MiniView as any,{data:data()}) as any;
  return {flush:view.flush,unmount:view.unmount,send:(more:any)=>view.render({data:data(more)}),
    type:(value:string)=>{field(view.flush()).props.onChange({target:{value,selectionStart:value.length}});return view.flush();}};
}
const field=(tree:any)=>walk(tree).find(n=>n.type==='textarea');
const heading=(tree:any)=>walk(tree).filter(n=>n.type==='header').map(n=>renderToStaticMarkup(n)).join();
const layoutHeight=()=>calls.filter(c=>c.op==='mini-layout').at(-1)!.payload.height;

test('a restored draft names its conversation in the compact composer, typed text does not',()=>{
  const view=mini({miniDraft:'還沒送出的草稿'});
  assert.equal(field(view.flush()).props.value,'還沒送出的草稿');
  assert.match(heading(view.flush()),/週末行程/);
  assert.equal(layoutHeight(),58);
  assert.equal(heading(view.type('')),'');
  assert.equal(layoutHeight(),40);
  assert.equal(heading(view.type('重新輸入')),'');
  listeners.visibility(false);
  listeners.visibility(true);
  assert.match(heading(view.flush()),/週末行程/);
  view.unmount();

  const empty=mini();
  listeners.visibility(true);
  assert.equal(heading(empty.type('新的訊息')),'');
  // The draft stays with its conversation and is named again when it returns.
  assert.equal(field(empty.send({miniTarget:undefined})).props.value,'');
  assert.equal(heading(empty.flush()),'');
  const back=empty.send({});
  assert.equal(field(back).props.value,'新的訊息');
  assert.match(heading(back),/週末行程/);
  empty.unmount();
});

test('a refused paste or drop is explained only for the two known reasons',()=>{
  assert.equal(transferRoom(false,false,0),0);
  assert.deepEqual(transferRoom(true,false,5),{slots:0,code:'file-transfer-unverified'});
  assert.deepEqual(transferRoom(true,true,0),{slots:0,code:'media-limit'});
  assert.equal(transferRoom(true,true,3),3);
  const view=mini();
  assert.deepEqual(plan('drop',false),{intercept:true,slots:5});
  assert.deepEqual(plan('paste',false),{intercept:false,slots:0,code:'file-transfer-unverified'});
  assert.deepEqual(plan('paste',true),{intercept:false,slots:0});
  report({busy:true});view.flush();
  assert.deepEqual(plan('paste',false),{intercept:false,slots:0});
  report({busy:false,items:[1,2,3,4,5].map(n=>({id:String(n),kind:'file',label:String(n)}))});view.flush();
  assert.deepEqual(plan('drop',false),{intercept:true,slots:0,code:'media-limit'});
  view.unmount();
});

test('failures before the send say that nothing was sent, and nothing is sent again',async()=>{
  for(const [code,text] of [['pre-send-unavailable',/沒有回應，訊息未送出/],['selected-preferences-unavailable',/模型設定，訊息未送出/]] as const){
    const view=mini();
    reply=async op=>op==='send'?{status:'failed',code}:undefined;
    labelled(view.type('你好'),'傳送訊息')[0].props.onClick();
    await settle();
    const tree=view.flush();
    assert.match(renderToStaticMarkup(walk(tree).find(n=>n.props.id==='mini-status')),text);
    assert.equal(field(tree).props.value,'你好');
    assert.equal(calls.filter(c=>c.op==='send').length,1);
    view.unmount();
  }
});

const capability=(supported=true)=>({supported,verification:'live-validated',health:'ready'});
const companion=(extra:any={}):any=>({
  settings:{enabled:true,tone:'warm',instructions:'',proactive:false,interval:60,dailyLimit:3,quietFrom:0,quietTo:0,autoMemory:true,revision:1},
  backend:{kind:'antigravity',capabilities:{send:capability(),persona:capability()}},
  selected:'s',draft:'草稿',conversationBusy:false,canSend:false,canRemove:true,
  conversations:[{slot:'s',title:'已儲存對話'}],turns:[],hasOlder:false,memories:[],...extra,
});
const chat=(extra:any)=>renderToStaticMarkup(React.createElement(CompanionView,{data:companion(extra),sendKey:'enter'}));

test('the companion chat explains a missing conversation, a waiting memory rule and each rejection',()=>{
  const gone=chat({unavailable:true});
  assert.match(gone,/已找不到這段對話，可以從清單刪除/);
  assert.doesNotMatch(gone,/寫下第一句話/);
  assert.equal(chat({unavailable:true,turns:[{id:'t',trigger:'text',text:'嗨',reply:'嗨'}]}).split('已找不到這段對話').length,2);
  assert.match(chat({}),/寫下第一句話/);

  const rule=(status:string,error?:string)=>({memoryRule:{enabled:true,canEnable:true,status,error}});
  assert.match(chat(rule('pending')),/正在同步記憶規則/);
  assert.match(chat(rule('withdrawal-pending')),/正在撤回舊的記憶規則/);
  assert.match(chat(rule('pending','companion-memory-rule-too-large')),/規則上限/);
  assert.match(chat(rule('pending','companion-native-unavailable')),/記憶規則同步失敗/);
  assert.doesNotMatch(chat(rule('written')),/記憶規則/);
  assert.equal(chat({...rule('pending'),sendRejection:'companion-memory-rule-not-written'}).split('記憶規則').length,2);

  for(const code of ['companion-client-disconnected','companion-native-unavailable','companion-native-store-unavailable',
    'companion-native-state-unavailable','companion-persona-not-written','companion-conversation-missing']){
    const text=chat({sendRejection:code});
    assert.match(text,/草稿已保留/,code);
    assert.doesNotMatch(text,/>訊息未送出。/,code);
    assert.ok(!text.includes(code));
  }
});

test('the memory tab says how many memories reach Antigravity',()=>{
  const memories=Array.from({length:18},(_,i)=>({id:String(i),revision:1,kind:'fact',text:'記憶'+i}));
  const page=(memoryRule:any)=>{
    const view=mount(CompanionView as any,{data:companion({memories,memoryRule}),sendKey:'enter'}) as any;
    walk(view.flush()).filter(n=>n.type==='button')[2].props.onClick();
    const html=renderToStaticMarkup(walk(view.flush()).find(n=>n.type?.name==='Memories'));
    view.unmount();
    return html;
  };
  const rule={enabled:true,canEnable:true,status:'written',synced:16};
  assert.match(page(rule),/只有最新的 16 筆記憶會同步到 Antigravity，目前共 18 筆/);
  assert.doesNotMatch(page({...rule,synced:18}),/只有最新/);
  assert.match(page({...rule,status:'pending',error:'companion-native-unavailable'}),/上次同步記憶規則失敗/);
});

test('hot action results mention an unchanged build and a supervisor that needs a restart',()=>{
  assert.deepEqual(hotActionNotes({}),{unchanged:undefined,restartIde:undefined});
  assert.match(hotActionNotes({noChanges:true}).unchanged!.title,/桌寵未重啟/);
  assert.match(hotActionNotes({hostRestartRequired:true}).restartIde!,/重新啟動 Antigravity/);
});

test('one permanently failed atlas leaves a usable but incomplete mask',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const source=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../assets/character.json'),'utf8')) as Character;
  let broken=(_:number)=>false;
  const solid=new Uint8ClampedArray(40*40*4);
  solid[(20*40+20)*4+3]=255;
  g.Image=class{
    onload=()=>{};onerror=()=>{};
    set src(url:string){const index=Number(/atlas\/(\d+)/.exec(url)![1]);queueMicrotask(()=>broken(index)?this.onerror():this.onload());}
  };
  g.document.createElement=()=>({getContext:()=>({clearRect(){},drawImage(){},getImageData:()=>({data:solid})})});
  t.after(()=>{delete g.Image;delete g.document.createElement;});
  const measure=async(id:string)=>{
    let done=false;
    const mask=characterMask({...source,id},'idle',()=>false).finally(()=>{done=true;});
    for(let i=0;!done;i++){assert.ok(i<1000);t.mock.timers.tick(100);await settle();}
    return (await mask)!;
  };
  broken=index=>index===3;
  const partial=await measure('one');
  assert.equal(partial.complete,false);
  assert.deepEqual(partial.bounds,{x:.5,y:.5,width:1/40,height:1/40});
  // The same character is measured again once the atlas can be loaded.
  broken=()=>false;
  assert.equal((await measure('one')).complete,true);
  broken=()=>true;
  assert.deepEqual(await measure('none'),{bounds:null,rows:[{x:0,y:0,width:1,height:1}],complete:false});
});
