import test from 'node:test';
import assert from 'node:assert/strict';
import {candidateRows,carryDismissed,closesPicker,findTrigger,firstEnabled,RangeSync} from '../panel-logic';

test('a trigger followed by whitespace is ordinary text',()=>{
 assert.equal(findTrigger('3 / 4 等於多少'),undefined);
 assert.equal(findTrigger('寄給 @ 小明'),undefined);
 assert.equal(findTrigger('a@b.c'),undefined);
 assert.equal(findTrigger('@小明\n明天'),undefined);
 assert.deepEqual(findTrigger('/'),{kind:'operation',start:0,query:''});
 assert.deepEqual(findTrigger('請看 @'),{kind:'mention',start:3,query:''});
 assert.deepEqual(findTrigger('@Design Doc'),{kind:'mention',start:0,query:'Design Doc'});
});

test('a dismissed trigger stays closed while later triggers still open',()=>{
 assert.equal(findTrigger('請看 /usr/bin 的內容',[3]),undefined);
 assert.deepEqual(findTrigger('請看 /usr/bin @小',[3]),{kind:'mention',start:12,query:'小'});
 assert.equal(closesPicker(true,'usr/bin 的',[],false),true);
 assert.equal(closesPicker(true,'usr/bin 的',[],true),false);
 assert.equal(closesPicker(true,'空白',[],false),false);
 assert.equal(closesPicker(true,'Design Doc',[{}],false),false);
});

test('a search box query without matches keeps the picker open',()=>{
 assert.equal(closesPicker(false,'my chat',[],false),false);
});

test('dismissed positions follow edits and end with their character',()=>{
 const mark={text:'看 @空白',starts:[2]};
 assert.deepEqual(carryDismissed(mark,'看 @空白x',6).starts,[2]);
 assert.deepEqual(carryDismissed(mark,'請看 @空白',1).starts,[3]);
 assert.deepEqual(carryDismissed(mark,'看 ',2).starts,[]);
 assert.deepEqual(carryDismissed(mark,'n',1).starts,[]);
 assert.deepEqual(carryDismissed({text:'/ab',starts:[0]},'//ab',1).starts,[1]);
 assert.deepEqual(carryDismissed({text:'@',starts:[0]},'@x',2).starts,[0]);
});

test('project rows are filtered locally and keep their availability',()=>{
 const projects=[{id:'1',name:'Alpha',canApply:true},{id:'2',name:'Beta'},{id:'3',name:'Alps',kind:'outside'}];
 assert.deepEqual(candidateRows('project','al',projects,true).map(row=>row.id),['1']);
 const rows=candidateRows('project','',projects,true);
 assert.deepEqual(rows.map(row=>(row as any).disabled),[false,true]);
 assert.equal(firstEnabled(rows.slice(1)),-1);
 assert.equal(candidateRows('mention','專案',[],true)[0].id,'select-project');
 assert.deepEqual(candidateRows('mention','專案',[],false),[]);
});

function range(t:any,delay:number){
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const sent:number[]=[],released:number[]=[];
 const replies:(()=>void)[]=[];
 const sync=new RangeSync(value=>{sent.push(value);return new Promise<void>(resolve=>{if(delay<0)replies.push(resolve);else setTimeout(resolve,delay);});},()=>released.push(Date.now()));
 return {sent,released,replies,sync,tick:async(ms:number)=>{for(let i=0;i<ms;i+=10){t.mock.timers.tick(10);await Promise.resolve();await Promise.resolve();}}};
}

test('a slider drag sends at most one value per 80 ms and ends with the final one',async t=>{
 const {sync,sent,tick}=range(t,0);
 sync.grab();
 for(let i=1;i<=30;i++){sync.change(100+i);await tick(10);}
 sync.commit();
 assert.ok(sent.length<=5,`${sent.length} sends`);
 assert.equal(sent.at(-1),130);
 const count=sent.length;
 sync.commit();await tick(1000);
 assert.equal(sent.length,count);
});

test('an older echo cannot release the thumb while values are unanswered',async t=>{
 const {sync,released,replies,tick}=range(t,-1);
 sync.grab();sync.change(110);sync.echo();
 await tick(100);sync.change(120);sync.commit();sync.echo();
 replies[0]();await tick(500);sync.echo();
 assert.deepEqual(released,[]);
 replies[1]();await tick(10);
 assert.deepEqual(released,[]);
 sync.echo();
 assert.equal(released.length,1);
});

test('a rejected value returns to the server value and closing the tab flushes',async t=>{
 const {sync,sent,released,tick}=range(t,0);
 sync.change(5);await tick(300);
 assert.equal(released.length,1);
 sync.change(6);sync.change(7);sync.dispose();await tick(1000);
 assert.deepEqual(sent,[5,6,7]);
 assert.equal(released.length,1);
});
