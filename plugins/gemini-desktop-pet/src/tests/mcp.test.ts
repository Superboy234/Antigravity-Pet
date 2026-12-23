import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestDirectory} from './scratch';

/** Starts the compiled stdio server against an explicit, empty data directory. */
function startServer(dataDir:string){
 const proc=spawn(process.execPath,[path.join(__dirname,'..','mcp.js')],{
  windowsHide:true,
  stdio:['pipe','pipe','ignore'],
  env:{...process.env,GEMINI_PET_DATA:dataDir},
 });
 const replies:any[]=[];
 readline.createInterface({input:proc.stdout!}).on('line',line=>replies.push(JSON.parse(line)));
 return {
  replies,
  send(message:unknown){proc.stdin!.write((typeof message==='string'?message:JSON.stringify(message))+'\n');},
  async reply(id:number){
   const deadline=Date.now()+10000;
   while(Date.now()<deadline){
    const found=replies.find(row=>row.id===id);
    if(found)return found;
    await delay(20);
   }
   assert.fail(`no reply for request ${id}`);
  },
  async close(){
   if(proc.exitCode!==null||proc.signalCode!==null)return;
   const exited=once(proc,'exit');
   proc.stdin!.end();
   await Promise.race([exited,delay(2000)]);
   if(proc.exitCode===null&&proc.signalCode===null){proc.kill();await exited;}
  },
 };
}

function playAction(id:number,actionId:string){
 return {jsonrpc:'2.0',id,method:'tools/call',params:{name:'play_action',arguments:{actionId}}};
}

function isRunning(pid:number){
 try{process.kill(pid,0);return true;}catch{return false;}
}

test('play_action still reaches a pet that has been running for more than seven days',{timeout:20000},async()=>{
 const dataDir=createTestDirectory();
 const inbox=path.join(dataDir,'inbox');
 // runtime.json is written once at start-up, so `started` only grows older while the pet keeps running.
 fs.writeFileSync(path.join(dataDir,'runtime.json'),JSON.stringify({pid:process.pid,started:Date.now()-8*86400000,version:'0.3.25',managed:true}));
 const server=startServer(dataDir);
 const seen:any[]=[];
 // Stand-in for the pet: acknowledge every action event the way main.ts does.
 const pet=setInterval(()=>{
  if(!fs.existsSync(inbox))return;
  for(const name of fs.readdirSync(inbox).filter(value=>value.endsWith('.json'))){
   const file=path.join(inbox,name);
   const event=JSON.parse(fs.readFileSync(file,'utf8'));
   fs.unlinkSync(file);
   seen.push(event);
   fs.mkdirSync(path.join(dataDir,'action-results'),{recursive:true});
   fs.writeFileSync(path.join(dataDir,'action-results',event.id+'.json'),JSON.stringify({ok:true,actionId:event.actionId}));
  }
 },20);
 try{
  server.send({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'list_actions',arguments:{}}});
  const listed=JSON.parse((await server.reply(1)).result.content[0].text);
  assert.ok(listed.actions.includes('wave'));
  server.send(playAction(2,'wave'));
  const played=await server.reply(2);
  assert.equal(played.result.isError,undefined,played.result.content[0].text);
  assert.deepEqual(JSON.parse(played.result.content[0].text),{ok:true,actionId:'wave'});
  assert.equal(seen.length,1);
  assert.equal(seen[0].event,'action');
  assert.equal(seen[0].actionId,'wave');
 }finally{
  clearInterval(pet);
  await server.close();
 }
});

test('play_action reports a pet that is not running without queueing the action',{timeout:20000},async()=>{
 const dataDir=createTestDirectory();
 const inbox=path.join(dataDir,'inbox');
 let deadPid=0;
 for(let attempt=0;attempt<5&&!deadPid;attempt++){
  const exited=spawnSync(process.execPath,['-e',''],{windowsHide:true,stdio:'ignore'});
  if(exited.pid&&!isRunning(exited.pid))deadPid=exited.pid;
 }
 assert.ok(deadPid,'could not obtain the id of an exited process');
 const server=startServer(dataDir);
 try{
  // A pet that crashed leaves its pid behind in a recently written runtime.json.
  fs.writeFileSync(path.join(dataDir,'runtime.json'),JSON.stringify({pid:deadPid,started:Date.now(),version:'0.3.25'}));
  server.send(playAction(1,'wave'));
  const crashed=await server.reply(1);
  assert.equal(crashed.result.isError,true);
  assert.equal(crashed.result.content[0].text,'桌寵尚未啟動');
  assert.equal(fs.existsSync(inbox)?fs.readdirSync(inbox).length:0,0);

  for(const [id,runtime] of [[2,{pid:null,stopped:Date.now(),version:'0.3.25'}],[3,{pid:'not-a-pid',started:Date.now()}],[4,{}]] as const){
   fs.writeFileSync(path.join(dataDir,'runtime.json'),JSON.stringify(runtime));
   server.send(playAction(id,'wave'));
   const stopped=await server.reply(id);
   assert.equal(stopped.result.isError,true);
   assert.equal(stopped.result.content[0].text,'桌寵尚未啟動');
  }
  assert.equal(fs.existsSync(inbox)?fs.readdirSync(inbox).length:0,0);
 }finally{
  await server.close();
 }
});

test('an over-long request line with an id is answered with a JSON-RPC error',{timeout:20000},async()=>{
 const server=startServer(createTestDirectory());
 try{
  const oversized=JSON.stringify(playAction(7,'x'.repeat(70000)));
  assert.ok(oversized.length>65536);
  server.send(oversized);
  server.send({jsonrpc:'2.0',id:8,method:'ping'});
  await server.reply(8);
  assert.deepEqual(server.replies.map(row=>row.id),[7,8]);
  assert.equal(server.replies[0].error.code,-32600);
  assert.equal(server.replies[0].result,undefined);

  // Notifications stay unanswered, whatever their size.
  server.send(JSON.stringify({jsonrpc:'2.0',method:'notifications/progress',params:{note:'x'.repeat(70000)}}));
  server.send({jsonrpc:'2.0',id:9,method:'ping'});
  await server.reply(9);
  assert.deepEqual(server.replies.map(row=>row.id),[7,8,9]);
 }finally{
  await server.close();
 }
});

test('every tool name stays short enough for the plugin loader',{timeout:20000},async()=>{
 const server=startServer(createTestDirectory());
 try{
  server.send({jsonrpc:'2.0',id:1,method:'tools/list'});
  const names:string[]=(await server.reply(1)).result.tools.map((tool:{name:string})=>tool.name);
  assert.ok(names.length>0);
  // The loader registers a tool as mcp_<plugin>_<server>_<tool> and drops it when that is longer than 64 characters.
  const prefix='mcp_gemini-desktop-pet_pet-actions_';
  assert.deepEqual(names.filter(name=>(prefix+name).length>64),[]);
 }finally{
  await server.close();
 }
});
