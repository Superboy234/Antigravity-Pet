import {UUID,NativeActivitySnapshot,NoticeTarget} from './protocol';
const statuses:Record<string,number>={CASCADE_RUN_STATUS_UNSPECIFIED:0,CASCADE_RUN_STATUS_IDLE:1,CASCADE_RUN_STATUS_RUNNING:2,CASCADE_RUN_STATUS_CANCELING:3,CASCADE_RUN_STATUS_BUSY:4};
export function activityCids(value:unknown):string[]{if(!Array.isArray(value)||!value.length||value.length>32||value.some(cid=>typeof cid!=='string'||!UUID.test(cid)))throw Error('invalid-activity-cids');return [...new Set(value)];}
function timestamp(value:unknown):number|undefined{if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)){const n=Date.parse(value);if(Number.isFinite(n))return n;}if(value&&typeof value==='object'){const {seconds,nanos=0}=value as any;if((typeof seconds==='number'&&Number.isSafeInteger(seconds)||typeof seconds==='string'&&/^-?\d{1,12}$/.test(seconds))&&Number.isInteger(nanos)&&nanos>=0&&nanos<1e9){const n=Number(seconds)*1000+nanos/1e6;if(Number.isSafeInteger(Math.trunc(n))&&n>=0&&n<=253402300799999)return n;}}}
function summaryRow(updates:any,cid:string){
 const row=updates&&Object.getOwnPropertyDescriptor(updates,cid)?.value;
 return row&&typeof row==='object'&&!Array.isArray(row)?row:undefined;
}
function sidebarTitle(cid:string,row:any){
 for(const value of [row.annotations?.title,row.summary]){
  const title=typeof value==='string'?value.trim().replace(/\s+/g,' '):'';
  if(title&&!UUID.test(title)&&title.toLowerCase()!==cid.slice(0,8).toLowerCase())return title.slice(0,100);
 }
}
function noticeTarget(updates:any,cid:string,row:any,title?:string):NoticeTarget|undefined{
 const seen=new Set([cid.toLowerCase()]);
 for(let depth=0;depth<=8;depth++){
  const metadata=row.trajectoryMetadata;
  const parent=metadata?.parentConversationId;
  if(parent===undefined||parent===''){
   if(Number(metadata?.nestingDepth)>0)return;
   const targetTitle=depth===0?title:sidebarTitle(cid,row);
   return {cid,...(targetTitle?{title:targetTitle}:{})};
  }
  if(typeof parent!=='string'||!UUID.test(parent)||seen.has(parent.toLowerCase()))return;
  row=summaryRow(updates,parent);
  if(!row)return;
  cid=parent;seen.add(cid.toLowerCase());
 }
}
/** Explicit-CID whitelist. Opt-in presentation metadata follows only a verified
 * parent chain. Waiting uses only the list's presence and length. */
export function publicActivity(raw:any,cids:string[],observedAt=Date.now(),includeTitles=false):NativeActivitySnapshot[]{
 return cids.map(cid=>{
  const row=summaryRow(raw?.updates,cid);
  const out:NativeActivitySnapshot={cid,source:'native-summary',observedAt,present:!!row,state:'unknown',mode:'unknown'};
  if(!row)return out;
  if(includeTitles){
   const title=sidebarTitle(cid,row),target=noticeTarget(raw.updates,cid,row,title);
   if(title)out.title=title;
   if(target)out.noticeTarget=target;
  }
  const status=typeof row.status==='string'?statuses[row.status]:row.status;
  if(Number.isInteger(status)&&status>=0&&status<=4)out.status=status;
  for(const key of ['notFullyIdle','hasRunningSubagents','killed','interrupted'] as const)if(typeof row[key]==='boolean')out[key]=row[key];
  if(Number.isInteger(row.backgroundTaskCount)&&row.backgroundTaskCount>=0&&row.backgroundTaskCount<=0xffffffff)out.backgroundTaskCount=row.backgroundTaskCount;
  const reason=row.latestExecutorTerminationReason;
  if(reason===1||reason==='EXECUTOR_TERMINATION_REASON_ERROR')out.terminationReason='error';
  else if(reason===2||reason==='EXECUTOR_TERMINATION_REASON_USER_CANCELED')out.terminationReason='canceled';
  const modifiedAt=timestamp(row.lastModifiedTime);if(modifiedAt!==undefined)out.modifiedAt=modifiedAt;
  if(out.killed){out.mode='interrupted';return out;}
  const waiting=Object.getOwnPropertyDescriptor(row,'waitingSteps')?.value;
  if(out.status!==3&&!out.interrupted&&Array.isArray(waiting)&&waiting.length>0){out.state='waiting';out.mode='blocked';return out;}
  const active=out.status===2||out.status===3||out.status===4||out.hasRunningSubagents===true||out.notFullyIdle===true;
  if(active){out.state='working';out.mode=out.status===3?'canceling':out.hasRunningSubagents?'subagents':out.notFullyIdle&&(out.status===0||out.status===1||out.status===undefined)?'background':'running';}
  else if(out.interrupted){out.mode='interrupted';}
  else if(out.status===1||(out.status===0||out.status===undefined)&&(out.notFullyIdle===false||out.hasRunningSubagents===false)){out.state=out.terminationReason==='error'?'error':'idle';out.mode='inactive';}
  return out;
 });
}
