import test from 'node:test';
import assert from 'node:assert/strict';
import {CardView} from '../card-view';
import {NoticeList,useSwipeDismiss} from '../notice-list';
import {mount,walk} from './w2-view-harness';

class FakeElement{closest(){return null;}}
let calls:Array<{op:string;payload:any}>=[];
let reply:()=>Promise<any>=async()=>({ok:true});
let outside:()=>void=()=>{};
const g=globalThis as any;
Object.assign(g,{
  window:g,Element:FakeElement,HTMLElement:FakeElement,innerWidth:350,innerHeight:80,
  document:{documentElement:{dataset:{}},hidden:false,addEventListener(){},removeEventListener(){}},
  addEventListener(){},removeEventListener(){},matchMedia:()=>({matches:false}),
  requestAnimationFrame:()=>1,cancelAnimationFrame(){},
  pet:{
    on:(name:string,fn:()=>void)=>{if(name==='outside')outside=fn;return ()=>{};},
    invoke:(op:string,payload:any)=>{calls.push({op,payload});return op==='inline-reply'?reply():Promise.resolve();},
  },
});
const settle=()=>new Promise(resolve=>setImmediate(resolve));

const withClass=(tree:any,name:string)=>walk(tree).find(n=>String(n.props.className??'').split(' ').includes(name));
const front=(tree:any)=>walk(tree).find(n=>n.type==='section'&&/^activity-card/.test(n.props.className??''));
const rows=(tree:any)=>walk(withClass(tree,'activity-expanded-list')??null).filter(n=>n.props.item);

const target={
  getBoundingClientRect:()=>({width:330}),setPointerCapture(){},hasPointerCapture:()=>false,
};
const pointer=(x:number,t:number)=>({pointerId:1,button:0,clientX:x,clientY:5,timeStamp:t,target:{},currentTarget:target}) as any;
function swipe(current:()=>any){
  current().onPointerDown(pointer(10,1));
  current().onPointerMove(pointer(150,50));
  current().onPointerMove(pointer(280,100));
  current().onPointerUp(pointer(280,110));
}

const item=(cid:string,extra:any={})=>({cid,status:'working',title:cid,caption:'處理中',...extra});
const question={cid:'P',id:'q1',question:'允許？',options:[{id:'deny',text:'拒絕'},{id:'allow-once',text:'僅允許這次'},{id:'allow-always',text:'永遠允許'}]};
const frame=(activities:any[],extra:any={})=>({activities,activity:activities[0],state:{settings:{},conversations:{},notices:[]},...extra});
function card(data:any){
  calls=[];
  const errors:string[]=[];
  const props=(d:any)=>({data:d,onError:(e:any)=>{errors.push(e.message);}});
  const view=mount(CardView as any,props(data)) as any;
  return {errors,flush:view.flush,unmount:view.unmount,send:(d:any)=>view.render(props(d))};
}
const click=(tree:any,label:string)=>walk(tree).find(n=>n.props['aria-label']===label).props.onClick();
const wheel=(tree:any,deltaY:number)=>tree.props.onWheel({deltaY,target:{}});
const input=(tree:any)=>withClass(tree,'activity-reply-input');

test('a swipe dismisses the swiped item once and frees the next card at once',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const log:string[]=[];
  const props=(cid:string)=>({enabled:true,resetKey:cid,onDismiss:()=>{log.push(cid);}});
  const hook=mount(useSwipeDismiss,props('A'));
  swipe(()=>hook.flush().handlers);
  assert.equal(hook.flush().exiting,true);
  const next=hook.render(props('B'));
  assert.deepEqual([next.exiting,next.offset,next.style.opacity,next.style.transform],[false,0,undefined,undefined]);
  t.mock.timers.tick(300);
  assert.deepEqual(log,['A']);
  hook.unmount();
  assert.deepEqual(log,['A']);
});

test('a row without a reset key stays hidden after its dismiss, and unmounting mid-exit still dismisses',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let count=0;
  const props={enabled:true,onDismiss:()=>{count++;}};
  const row=mount(useSwipeDismiss,props);
  swipe(()=>row.flush().handlers);
  t.mock.timers.tick(300);
  assert.equal(count,1);
  assert.equal(row.flush().exiting,true);
  const second=mount(useSwipeDismiss,props);
  swipe(()=>second.flush().handlers);
  second.unmount();
  t.mock.timers.tick(300);
  assert.equal(count,2);
});

test('front card: swipe exit survives a front change and never hides a permission',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const view=card(frame([item('A'),item('B')]));
  swipe(()=>front(view.flush()).props);
  assert.equal(front(view.flush()).props['data-dismissing'],'true');
  const tree=view.send(frame([item('A',{question:{...question,cid:'A'}}),item('B')]));
  assert.equal(front(tree).props['data-dismissing'],undefined);
  assert.equal(front(tree).props['data-glass-id'],'activity-front');
  t.mock.timers.tick(300);
  assert.equal(calls.filter(c=>c.op==='dismiss-activity').length,0,'a question must not be acknowledged by an earlier swipe');
  view.unmount();

  const other=card(frame([item('A'),item('B')]));
  swipe(()=>front(other.flush()).props);
  const swapped=other.send(frame([item('B'),item('A',{caption:'新進度'})]));
  assert.equal(front(swapped).props.style.opacity,undefined);
  t.mock.timers.tick(300);
  assert.deepEqual(calls.filter(c=>c.op==='dismiss-activity').map(c=>c.payload),[{cid:'A'}]);
  other.unmount();
});

test('a question collapses the expanded stack and shows its answer buttons',()=>{
  const view=card(frame([item('A'),item('B')]));
  wheel(view.flush(),40);
  assert.equal(rows(view.flush()).length,2);
  const asked=view.send(frame([item('A'),item('B'),item('P',{status:'waiting',question})]));
  assert.equal(rows(asked).length,0);
  assert.equal(walk(withClass(asked,'activity-options')).filter(n=>n.type==='button').length,3);
  assert.equal(rows(view.send(frame([item('A'),item('B')]))).length,0,'the list must not pop open after the answer');
  view.unmount();
});

test('wheel opens notices from a badge-only broadcast, activities first',()=>{
  const view=card(frame([item('A')],{noticeCount:2}));
  wheel(view.flush(),40);
  assert.deepEqual(calls.filter(c=>c.op==='toggle-notifications').map(c=>c.payload),[{open:true}]);
  view.send(frame([item('A'),item('B')],{noticeCount:2}));
  wheel(view.flush(),-1);
  wheel(view.flush(),40);
  assert.equal(rows(view.flush()).length,2);
  assert.equal(calls.filter(c=>c.op==='toggle-notifications').length,1);
  view.unmount();
});

test('a list reopened after being scrolled can collapse again',()=>{
  const view=card(frame([item('A'),item('B')]));
  wheel(view.flush(),40);
  withClass(view.flush(),'activity-expanded-list').props.onScroll({currentTarget:{scrollTop:200}});
  click(view.flush(),'收合清單');
  wheel(view.flush(),40);
  assert.equal(rows(view.flush()).length,2);
  wheel(view.flush(),-40);
  assert.equal(rows(view.flush()).length,0);
  view.unmount();
});

test('an inline draft survives blur, reordering and a question, and is dropped on explicit close',()=>{
  const view=card(frame([item('A'),item('B')]));
  click(view.flush(),'追問回覆');
  input(view.flush()).props.onChange({target:{value:'草稿'}});
  outside();
  assert.equal(input(view.flush()),undefined);
  click(view.flush(),'追問回覆');
  assert.equal(input(view.flush()).props.value,'草稿');
  const swapped=view.send(frame([item('B'),item('A')]));
  assert.equal(front(swapped).key,'A');
  assert.equal(input(swapped).props.value,'草稿');
  const asked=view.send(frame([item('P',{status:'waiting',question}),item('A')]));
  assert.equal(front(asked).key,'P');
  assert.equal(input(asked),undefined);
  assert.equal(calls.filter(c=>c.op==='card-focus').at(-1)!.payload.focusable,false);
  click(view.send(frame([item('A'),item('B')])),'追問回覆');
  assert.equal(input(view.flush()).props.value,'草稿');
  click(view.flush(),'關閉追問輸入框');
  click(view.flush(),'追問回覆');
  assert.equal(input(view.flush()).props.value,'');
  view.unmount();
});

test('an unknown send result is shown on its card after the reply form closed, without another send',async()=>{
  let resolve:(value:any)=>void=()=>{};
  reply=()=>new Promise(done=>{resolve=done;});
  const view=card(frame([item('A'),item('B')]));
  click(view.flush(),'追問回覆');
  input(view.flush()).props.onChange({target:{value:'追問'}});
  withClass(view.flush(),'activity-inline-reply').props.onSubmit({preventDefault(){}});
  view.flush();
  outside();
  view.flush();
  resolve({ok:false,error:'傳送結果待確認'});
  await settle();
  const alerts=walk(front(view.flush())).filter(n=>n.type?.name==='ReplyError').map(n=>n.props.text);
  assert.deepEqual(alerts,['傳送結果待確認']);
  assert.equal(input(view.flush()),undefined,'the form must stay closed');
  assert.deepEqual(view.errors,[]);
  assert.equal(calls.filter(c=>c.op==='inline-reply').length,1);
  view.unmount();
});

test('a confirmed send leaves a reply opened for another conversation alone',async()=>{
  let resolve:(value:any)=>void=()=>{};
  reply=()=>new Promise(done=>{resolve=done;});
  const view=card(frame([item('A')]));
  click(view.flush(),'追問回覆');
  input(view.flush()).props.onChange({target:{value:'給 A'}});
  withClass(view.flush(),'activity-inline-reply').props.onSubmit({preventDefault(){}});
  view.flush();
  outside();
  view.flush();
  view.send(frame([item('B'),item('A')]));
  click(view.flush(),'追問回覆');
  resolve({ok:true});
  await settle();
  assert.equal(front(view.flush()).key,'B');
  assert.ok(input(view.flush()));
  click(view.flush(),'關閉追問輸入框');
  click(view.send(frame([item('A')])),'追問回覆');
  assert.equal(input(view.flush()).props.value,'','the sent draft must be gone');
  view.unmount();
});

test('a notice whose dismissal fails becomes visible again',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let settled:()=>void=()=>{};
  const row=mount(useSwipeDismiss,{enabled:true,onDismiss:()=>new Promise<void>(done=>{settled=done;})});
  swipe(()=>row.flush().handlers);
  t.mock.timers.tick(300);
  assert.equal(row.flush().exiting,true);
  settled();
  await settle();
  assert.deepEqual([row.flush().exiting,row.flush().offset],[false,0]);
  row.unmount();
});

test('notice rows receive value-equal props across cloned broadcasts',()=>{
  const cid='11111111-1111-4111-8111-111111111111',parent='22222222-2222-4222-8222-222222222222';
  const state=():any=>({settings:{},conversations:{},notices:[{id:'n',cid,at:1,kind:'done',title:'標題',caption:'完成'}]});
  const sync=()=>{};
  const props=(value:any)=>({state:value,busy:false,onSyncGlass:sync,onError:()=>{}});
  const list=mount(NoticeList as any,props(state())) as any;
  const row=(tree:any)=>walk(withClass(tree,'notice-sheet-list')).find(n=>n.key==='n');
  const first=row(list.flush()),second=row(list.render(props(state())));
  assert.equal(first.type.$$typeof,Symbol.for('react.memo'));
  assert.equal(first.type.compare,null);
  for(const [name,value] of Object.entries(first.props))assert.ok(Object.is(value,second.props[name]),name);
  const moved=state();
  moved.notices[0].target={cid:parent,title:'上層對話'};
  const third=row(list.render(props(moved)));
  assert.deepEqual([third.props.title,third.props.destination],['上層對話',parent]);
});

test('a card transform transition is measured every frame for a bounded time under dcomp',t=>{
  const queue:Array<()=>void>=[];
  const original=g.requestAnimationFrame;
  g.requestAnimationFrame=(fn:()=>void)=>queue.push(fn);
  g.document.documentElement.dataset.material='dcomp';
  let now=1000;
  t.mock.method(performance,'now',()=>now);
  const view=card(frame([item('A')]));
  const run=(glassId:string|undefined,propertyName:string)=>{
    queue.length=0;
    const node=Object.assign(new FakeElement(),{dataset:{glassId}});
    view.flush().props.onTransitionRun({target:node,nativeEvent:{propertyName}});
    let frames=0;
    while(queue.length){queue.shift()!();now+=16;assert.ok(++frames<100);}
    return frames;
  };
  try{
    assert.equal(run('activity-front','opacity'),0);
    assert.equal(run(undefined,'transform'),0);
    const frames=run('activity-front','transform');
    assert.ok(frames>=16&&frames<=21,String(frames));
    view.unmount();
  }finally{
    g.requestAnimationFrame=original;
    delete g.document.documentElement.dataset.material;
  }
});
