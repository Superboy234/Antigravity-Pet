import readline from 'node:readline';import path from 'node:path';import fs from 'node:fs';import {randomUUID} from 'node:crypto';import {atomic,read,DATA} from './io';import {Character,validateCharacter} from './core';
import {selectedCharacter} from './characters';
const root=path.resolve(__dirname,'..');const character=read<Character>(path.join(root,'assets/character.json'),{} as Character);validateCharacter(character);
// runtime.json is written once at start-up and cleared on a clean quit, so its age says nothing about whether the pet is running.
function running(pid:unknown){
  if(!Number.isSafeInteger(pid)||(pid as number)<=0)return false;
  try{process.kill(pid as number,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH';}
}
function output(x:unknown){process.stdout.write(JSON.stringify(x)+'\n');}
async function call(name:string,args:any){
  const character=selectedCharacter().manifest;
  if(name==='list_actions')return {apiVersion:1,character:character.id,actions:Object.keys(character.actions)};
  if(name!=='play_action'||!args||typeof args.actionId!=='string'||Object.keys(args).some(k=>k!=='actionId')||!Object.hasOwn(character.actions,args.actionId))throw Error('僅允許已宣告的角色動作');
  const runtime=read<any>(path.join(DATA,'runtime.json'),{});if(!running(runtime?.pid))throw Error('桌寵尚未啟動');
  const id=randomUUID(),request=path.join(DATA,'inbox',id+'.json');atomic(request,{event:'action',id,actionId:args.actionId,at:Date.now()});
  const file=path.join(DATA,'action-results',id+'.json');for(let i=0;i<30;i++){await new Promise(r=>setTimeout(r,100));const result=read<any>(file,null);if(result){fs.unlinkSync(file);if(!result.ok)throw Error(result.error||'動作未執行');return result;}}
  try{fs.unlinkSync(request);}catch{/* Already taken by the pet; the outcome stays unconfirmed. */}
  throw Error('桌寵未確認動作；未重試');
}
readline.createInterface({input:process.stdin}).on('line',async line=>{let req:any;try{req=JSON.parse(line);if(req.id===undefined)return;
  // An over-long line is still refused, but a request that carries an id is told so instead of being left to time out.
  if(line.length>65536){output({jsonrpc:'2.0',id:req.id,error:{code:-32600,message:'Request too large'}});return;}let result:any;
  if(req.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'gemini-pet-actions',version:'0.2.0'}};
  else if(req.method==='ping')result={};
  else if(req.method==='tools/list')result={tools:[{name:'list_actions',description:'查詢目前角色支援的動作；不操作桌面。',inputSchema:{type:'object',properties:{},additionalProperties:false}},{name:'play_action',description:'播放 list_actions 列出的角色動畫。成功表示桌寵已繪出動作畫格。',inputSchema:{type:'object',properties:{actionId:{type:'string'}},required:['actionId'],additionalProperties:false}}]};
  else if(req.method==='tools/call'){try{result={content:[{type:'text',text:JSON.stringify(await call(req.params?.name,req.params?.arguments))}]};}catch(e){result={isError:true,content:[{type:'text',text:(e as Error).message}]};}}
  else{output({jsonrpc:'2.0',id:req.id,error:{code:-32601,message:'Unknown method'}});return;}output({jsonrpc:'2.0',id:req.id,result});
}catch{if(req?.id!==undefined)output({jsonrpc:'2.0',id:req.id,error:{code:-32602,message:'Invalid request'}});}});
