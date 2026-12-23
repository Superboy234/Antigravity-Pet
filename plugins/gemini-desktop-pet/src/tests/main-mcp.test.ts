import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {createTestDirectory} from './scratch';

/** Runs the real MCP entry once; answer() plays the pet. */
async function play(pid:unknown,answer=true){
 const data=createTestDirectory(),inbox=path.join(data,'inbox');
 fs.writeFileSync(path.join(data,'runtime.json'),JSON.stringify({pid,started:Date.now()-8*86400000}));
 const child=spawn(process.execPath,[path.join(__dirname,'../mcp.js')],{env:{...process.env,GEMINI_PET_DATA:data},stdio:['pipe','pipe','inherit']});
 const output=new Promise<any>(resolve=>child.stdout.once('data',chunk=>resolve(JSON.parse(String(chunk)))));
 const requested=()=>fs.existsSync(inbox)?fs.readdirSync(inbox).filter(n=>n.endsWith('.json')):[];
 let seen=0;
 const pet=setInterval(()=>{for(const name of requested()){
  seen++;if(!answer)continue;
  fs.mkdirSync(path.join(data,'action-results'),{recursive:true});fs.unlinkSync(path.join(inbox,name));
  fs.writeFileSync(path.join(data,'action-results',name),JSON.stringify({ok:true,actionId:'wave'}));
 }},20);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'play_action',arguments:{actionId:'wave'}}})+'\n');
 try{const {result}=await output;return {error:result.isError?result.content[0].text:undefined,seen,left:requested().length};}
 finally{clearInterval(pet);child.stdin.end();}
}

test('a pet that has been running for more than a week still accepts actions',async()=>{
 const {error,seen}=await play(process.pid);assert.equal(error,undefined);assert.equal(seen,1);
});

test('a dead, missing or malformed pid is refused before anything is queued',async()=>{
 const dead=spawnSync(process.execPath,['-e','']).pid;
 for(const pid of [dead,null,0,-1,'x'])assert.deepEqual(await play(pid),{error:'桌寵尚未啟動',seen:0,left:0});
});

test('an unanswered request is withdrawn and reported as unconfirmed',async()=>{
 const {error,seen,left}=await play(process.pid,false);
 assert.match(error!,/未重試/);assert.ok(seen>0);assert.equal(left,0);
});
