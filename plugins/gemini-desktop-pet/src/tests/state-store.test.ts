import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test,{type TestContext} from 'node:test';
import {atomic,atomicText,readStrict,UnreadableData} from '../io';
import {acknowledge,apply,initial,migrate,type PetEvent,type PetState} from '../core';
import {StateStore,UiStateWriter,lastGoodFile,loadState,pruneResults,pruneTemporary,serializeState,stateFile} from '../state-store';
import {createTestDirectory} from './scratch';

const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002';
const event=(id:string,at:number,name:string,extra:Partial<PetEvent>={}):PetEvent=>({version:1,cid:a,id,at,event:name,source:'hook',...extra});
const failure=(code:string)=>Object.assign(Error(code),{code});
const windows={skip:process.platform!=='win32'};
const load=(file:string)=>JSON.parse(fs.readFileSync(file,'utf8'));
const temporary=(dir:string)=>fs.readdirSync(dir).filter(name=>name.endsWith('.tmp'));
function sample(){
 const state=initial();
 apply(state,event('start',1000,'PreInvocation'));
 apply(state,event('stop',2000,'Stop',{fullyIdle:true,public:'private answer '.repeat(40)}));
 return state;
}
function setup(t:TestContext,state:PetState=sample()){
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
 const dir=createTestDirectory(),health:boolean[]=[];let commits=0;
 const store=new StateStore({dir,snapshot:()=>state,now:()=>Date.now(),committed:()=>{commits++;},health:ok=>health.push(ok)});
 return {dir,state,store,health,commits:()=>commits,tick:(ms:number)=>t.mock.timers.tick(ms)};
}
const change=(state:PetState)=>{state.settings.x=(state.settings.x??0)+1;};

test('atomic writes retry a brief lock on the same temporary file',windows,t=>{
 const dir=createTestDirectory(),file=path.join(dir,'x.json'),rename=fs.renameSync;let calls=0;
 fs.writeFileSync(file,'"old"');
 t.mock.method(fs,'renameSync',(from:string,to:string)=>{if(++calls<3)throw failure(calls===1?'EPERM':'EBUSY');rename(from,to);});
 atomic(file,'new');
 assert.equal(calls,3);assert.equal(load(file),'new');assert.deepEqual(temporary(dir),[]);
});

test('a write that cannot finish throws, keeps the old file and leaves no temporary file',t=>{
 const dir=createTestDirectory(),file=path.join(dir,'x.json');
 fs.writeFileSync(file,'"old"');
 const rename=t.mock.method(fs,'renameSync',()=>{throw failure('EPERM');});
 assert.throws(()=>atomic(file,'new'),{code:'EPERM'});
 rename.mock.restore();
 t.mock.method(fs,'writeFileSync',()=>{throw failure('ENOSPC');});
 assert.throws(()=>atomicText(file,'new'),{code:'ENOSPC'});
 assert.equal(load(file),'old');assert.deepEqual(temporary(dir),[]);
});

test('a synced write reaches the disk before the rename',t=>{
 const file=path.join(createTestDirectory(),'x.json'),order:string[]=[],sync=fs.fsyncSync,rename=fs.renameSync;
 t.mock.method(fs,'fsyncSync',(fd:number)=>{order.push('sync');sync(fd);});
 t.mock.method(fs,'renameSync',(from:string,to:string)=>{order.push('rename');rename(from,to);});
 atomicText(file,'1',true);atomicText(file,'2');
 assert.deepEqual(order,['sync','rename','rename']);
});

test('the saved form is compact, drops unread text, and loads into this and earlier builds',()=>{
 const state=sample(),text=serializeState(state),raw=JSON.parse(text);
 assert.ok(!text.includes('\n'));
 assert.deepEqual([raw.conversations[a].history,raw.conversations[a].answer,raw.conversations[a].draft],[[],'','']);
 assert.equal(state.conversations[a].history.length,2);assert.notEqual(state.conversations[a].answer,'');
 const loaded=migrate(raw);
 for(const key of ['settings','seen','notices','trackedCid'] as const)assert.deepEqual(loaded[key],state[key]);
 assert.equal(loaded.conversations[a].caption,state.conversations[a].caption);
 assert.equal(apply(loaded,event('next',3000,'PreInvocation')),true);
 assert.equal(loaded.conversations[a].history.length,1);
});

test('activity is coalesced until it pauses, with a bounded wait',t=>{
 const {store,state,commits,tick}=setup(t);
 for(let n=0;n<10;n++){change(state);store.mark('activity');tick(499);}
 assert.equal(commits(),0);
 tick(10);assert.equal(commits(),1);
 change(state);store.mark('activity');tick(1999);assert.equal(commits(),1);
 tick(1);assert.equal(commits(),2);
 tick(60000);assert.equal(commits(),2);
});

test('an urgent change pulls a pending activity save in, and later activity cannot push it back',t=>{
 const {dir,store,state,commits,tick}=setup(t);
 change(state);store.mark('activity');tick(100);
 acknowledge(state,a,['stop']);store.mark('urgent');tick(400);store.mark('activity');
 assert.equal(commits(),0);
 tick(100);assert.equal(commits(),1);
 assert.deepEqual(load(stateFile(dir)).notices,[]);
});

test('identical content is not written again',t=>{
 const {store,state,commits,tick}=setup(t);
 store.flush();store.mark('urgent');tick(500);assert.equal(commits(),1);
 change(state);store.mark('urgent');tick(500);assert.equal(commits(),2);
});

test('a failed save never escapes the timer, is retried without another change, and reports once',t=>{
 const {dir,store,state,commits,health,tick}=setup(t);
 store.flush();
 const rename=t.mock.method(fs,'renameSync',()=>{throw failure('EIO');});
 change(state);store.mark('urgent');tick(500);
 assert.deepEqual(health,[false]);
 change(state);store.mark('urgent');tick(500);
 assert.equal(rename.mock.callCount(),1);
 tick(500);assert.equal(rename.mock.callCount(),2);assert.deepEqual(health,[false]);
 rename.mock.restore();
 tick(2000);assert.equal(commits(),2);assert.deepEqual(health,[false,true]);
 assert.equal(load(stateFile(dir)).settings.x,state.settings.x);assert.deepEqual(temporary(dir),[]);
});

test('closing saves pending changes, retries, and never throws or schedules again',t=>{
 const {dir,store,state,tick}=setup(t),rename=fs.renameSync;let calls=0;
 change(state);store.mark('activity');
 const mock=t.mock.method(fs,'renameSync',(from:string,to:string)=>{if(++calls===1)throw failure('EIO');rename(from,to);});
 assert.equal(store.close(),true);
 assert.equal(load(stateFile(dir)).settings.x,1);assert.equal(load(lastGoodFile(dir)).settings.x,1);
 mock.mock.restore();
 const blocked=new StateStore({dir,snapshot:()=>state,now:()=>Date.now()});
 const failing=t.mock.method(fs,'renameSync',()=>{throw failure('EIO');});
 assert.equal(blocked.close(),false);
 const attempts=failing.mock.callCount();
 blocked.mark('urgent');tick(60000);assert.equal(failing.mock.callCount(),attempts);
});

test('the last-good copy follows exclusions at once and other changes slowly',t=>{
 const {dir,store,state,tick}=setup(t),copy=()=>load(lastGoodFile(dir)).settings;
 store.flush();
 change(state);store.flush();assert.equal(copy().x,undefined);
 state.settings.excluded=[b];store.flush();assert.deepEqual(copy().excluded,[b]);
 tick(30*60000);change(state);store.flush();assert.equal(copy().x,2);
});

test('a damaged state file is kept aside and the last-good copy is used',()=>{
 for(const damage of ['','{"schemaVersion":3,"conv','\0'.repeat(64),'null','[]']){
  const dir=createTestDirectory(),saved=initial();saved.settings.excluded=[b];
  fs.writeFileSync(stateFile(dir),damage);fs.writeFileSync(lastGoodFile(dir),serializeState(saved));
  const {state,recovery}=loadState(dir,42);
  assert.equal(recovery,'restored-last-good');assert.deepEqual(state.settings.excluded,[b]);
  assert.equal(fs.readFileSync(stateFile(dir)+'.corrupt-42','utf8'),damage);
  assert.deepEqual(load(stateFile(dir)).settings.excluded,[b]);
  assert.equal(loadState(dir).recovery,undefined);
 }
});

test('a recovery whose write fails is repeated on the next start instead of falling back to defaults',t=>{
 for(const copyFails of [false,true]){
  const dir=createTestDirectory(),saved=initial();saved.settings.excluded=[b];
  fs.writeFileSync(stateFile(dir),'{');fs.writeFileSync(lastGoodFile(dir),serializeState(saved));
  const write=t.mock.method(fs,'writeFileSync',()=>{throw failure('ENOSPC');});
  const copy=copyFails?t.mock.method(fs,'copyFileSync',()=>{throw failure('ENOSPC');}):undefined;
  const first=loadState(dir,42);
  assert.equal(new StateStore({dir,snapshot:()=>first.state}).close(),false);
  write.mock.restore();copy?.mock.restore();
  assert.equal(first.recovery,'restored-last-good');
  assert.equal(fs.existsSync(stateFile(dir)),!copyFails);assert.equal(fs.readFileSync(stateFile(dir)+'.corrupt-42','utf8'),'{');
  const second=loadState(dir,43);
  assert.equal(second.recovery,'restored-last-good');assert.deepEqual(second.state.settings.excluded,[b]);
  assert.equal(new StateStore({dir,snapshot:()=>second.state}).close(),true);
  for(const file of [stateFile(dir),lastGoodFile(dir)])assert.deepEqual(load(file).settings.excluded,[b]);
  assert.equal(loadState(dir).recovery,undefined);
 }
});

test('a last-good copy with stale exclusions is retried without failing the state save',t=>{
 const {dir,store,state,commits,health,tick}=setup(t),copy=()=>load(lastGoodFile(dir)).settings,rename=fs.renameSync;
 store.flush();
 const mock=t.mock.method(fs,'renameSync',(from:string,to:string)=>{if(to===lastGoodFile(dir))throw failure('EIO');rename(from,to);});
 state.settings.excluded=[b];store.mark('urgent');tick(500);
 assert.deepEqual(load(stateFile(dir)).settings.excluded,[b]);assert.deepEqual(copy().excluded,[]);
 tick(1000);mock.mock.restore();
 tick(1999);assert.deepEqual(copy().excluded,[]);
 tick(1);assert.deepEqual(copy().excluded,[b]);
 assert.equal(commits(),2);assert.deepEqual(health,[]);
 const writes=t.mock.method(fs,'renameSync');tick(60000);assert.equal(writes.mock.callCount(),0);
});

test('without a usable copy the pet starts from defaults and keeps both damaged files',()=>{
 const dir=createTestDirectory();
 fs.writeFileSync(stateFile(dir),'{');fs.writeFileSync(lastGoodFile(dir),'}');
 const {state,recovery}=loadState(dir,42);
 assert.equal(recovery,'reset-defaults');assert.deepEqual(state,initial());
 assert.equal(fs.readFileSync(stateFile(dir)+'.corrupt-42','utf8'),'{');
 assert.equal(fs.readFileSync(lastGoodFile(dir)+'.corrupt-42','utf8'),'}');
});

test('newer data and locked files are errors, not damage',t=>{
 const dir=createTestDirectory(),newer='{"schemaVersion":4}';
 fs.writeFileSync(stateFile(dir),newer);
 assert.throws(()=>loadState(dir),/較新資料版本/);
 fs.writeFileSync(stateFile(dir),'{');fs.writeFileSync(lastGoodFile(dir),newer);
 assert.throws(()=>loadState(dir),/較新資料版本/);
 assert.deepEqual(fs.readdirSync(dir).sort(),['state.json','state.last-good.json']);
 t.mock.method(fs,'readFileSync',()=>{throw failure('EBUSY');});
 assert.throws(()=>loadState(dir),{code:'EBUSY'});
 assert.deepEqual(fs.readdirSync(dir).sort(),['state.json','state.last-good.json']);
});

test('a brief read lock is retried, and a missing file is a fresh profile',windows,t=>{
 const dir=createTestDirectory(),file=path.join(dir,'x.json'),read=fs.readFileSync;let calls=0;
 assert.equal(readStrict(file),undefined);assert.deepEqual(loadState(dir),{state:initial()});
 fs.writeFileSync(file,'\uFEFF{"ok":true}');
 const mock=t.mock.method(fs,'readFileSync',(...args:Parameters<typeof read>)=>{if(++calls===1)throw failure('EBUSY');return read(...args);});
 assert.deepEqual(readStrict(file),{ok:true});
 mock.mock.restore();
 fs.writeFileSync(file,'{');assert.throws(()=>readStrict(file),UnreadableData);
});

test('a legacy file is migrated with a complete backup',()=>{
 const dir=createTestDirectory(),legacy={schemaVersion:2,settings:{size:200},conversations:{[a]:{state:'done',at:2e12,history:[{at:1,text:'kept',source:'hook'}]}}};
 fs.writeFileSync(stateFile(dir),JSON.stringify(legacy));
 assert.equal(loadState(dir,42).state.settings.size,200);
 assert.deepEqual(load(path.join(dir,'migration-backups/42.json')),legacy);
 assert.equal(load(stateFile(dir)).schemaVersion,3);
});

test('ui-state is rewritten only when more than timestamps changed',t=>{
 const file=path.join(createTestDirectory(),'ui-state.json'),writer=new UiStateWriter(file);
 const view=(at:number,ok=true,size=180)=>({pid:7,avatarDataUri:'data:image/png;base64,AAAA',settings:{size},health:{bridge:{ok,at,code:'connected'}},updatedAt:at});
 assert.equal(writer.write(view(1)),true);
 assert.deepEqual(load(file),{pid:7,settings:{size:180},health:{bridge:{ok:true,at:1,code:'connected'}},updatedAt:1});
 assert.equal(writer.write(view(2)),false);assert.equal(load(file).updatedAt,1);
 assert.equal(writer.write(view(3,false)),true);
 const rename=t.mock.method(fs,'renameSync',()=>{throw failure('EIO');});
 assert.throws(()=>writer.write(view(4,false,200)));
 rename.mock.restore();
 assert.equal(writer.write(view(5,false,200)),true);
 assert.equal(new UiStateWriter(file).write(view(6,false,200)),true);
});

test('cleanup removes only old results and orphaned temporary files',()=>{
 const dir=createTestDirectory(),now=Date.now(),id='00000000-0000-4000-8000-00000000000f';
 const put=(name:string,age:number)=>{const file=path.join(dir,name);fs.writeFileSync(file,'x');fs.utimesSync(file,new Date(now-age),new Date(now-age));};
 put(`state.json.${id}.tmp`,2*3600000);put(`ui-state.json.${id}.tmp`,60000);put('notes.tmp',9*3600000);
 put('old.json',6*60000);put('new.json',60000);put('state.json.corrupt-1',9*3600000);
 fs.mkdirSync(path.join(dir,'electron'));put(`electron/x.${id}.tmp`,9*3600000);
 pruneTemporary([dir,path.join(dir,'missing')],now);
 assert.deepEqual(fs.readdirSync(dir).sort(),['electron','new.json','notes.tmp','old.json','state.json.corrupt-1',`ui-state.json.${id}.tmp`].sort());
 assert.equal(fs.readdirSync(path.join(dir,'electron')).length,1);
 pruneResults(dir,now);
 assert.ok(!fs.existsSync(path.join(dir,'old.json')));assert.ok(fs.existsSync(path.join(dir,'new.json')));
});
