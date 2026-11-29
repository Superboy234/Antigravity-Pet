import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {randomUUID} from 'node:crypto';import {UUID,PetEvent} from './core';import {emit,atomic,DATA} from './io';
export function publicAnswer(cid:string):string|undefined{
  if(!UUID.test(cid))return;const file=path.join(os.homedir(),'.gemini/antigravity/brain',cid,'.system_generated/logs/transcript.jsonl');
  try{const fd=fs.openSync(file,'r');let text='';try{const size=fs.fstatSync(fd).size;const start=Math.max(0,size-262144);const buf=Buffer.alloc(size-start);fs.readSync(fd,buf,0,buf.length,start);text=buf.toString('utf8');if(start)text=text.slice(text.indexOf('\n')+1);}finally{fs.closeSync(fd);}let answer:string|undefined;for(const line of text.split('\n')){try{const item=JSON.parse(line);if(item.type==='PLANNER_RESPONSE'&&typeof item.content==='string'&&item.content.trim())answer=item.content.slice(0,32000);}catch{}}return answer;}catch{return;}}
export function transform(raw:any,event:string):PetEvent|undefined{
  if(!UUID.test(raw?.conversationId))return;
  if(raw.modelName&&!/gemini|argon|flash|pro/i.test(raw.modelName))return;
  let tool=raw.toolCall?.name;const args=raw.toolCall?.args;if(tool==='call_mcp_tool'&&args)tool=args.ToolName??args.tool_name??args.toolName??tool;
  return {version:1,id:randomUUID(),cid:raw.conversationId,at:Date.now(),event,source:'hook',tool:typeof tool==='string'?tool.slice(0,160):undefined,error:!!raw.error,fullyIdle:raw.fullyIdle===true?true:raw.fullyIdle===false?false:undefined,public:publicAnswer(raw.conversationId)};
}
if(require.main===module){const event=process.argv[2];let bytes=0;let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>{bytes+=Buffer.byteLength(s);if(bytes<=1048576)input+=s;});process.stdin.on('end',()=>{try{if(bytes>1048576)throw Error();const out=transform(JSON.parse(input),event);if(out){emit(out);atomic(path.join(DATA,'hook-health.json'),{at:Date.now(),event});}}catch{}finally{process.stdout.write(JSON.stringify(event==='PreToolUse'?{decision:'allow'}:{}));}});}
