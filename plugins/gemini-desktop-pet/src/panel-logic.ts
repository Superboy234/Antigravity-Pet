import type {ContextItem,Project} from './bridge';

export type Row=ContextItem|(Project&{disabled?:boolean})|{id:string;label:string;projectCategory:true;disabled:boolean};
export type Results={key:string;menu:string;query:string;rows:unknown[];failed:boolean};
export type Dismissed={text:string;starts:number[]};

/** With a code the preload explains the refusal; a plain 0 stays silent. */
export type TransferRoom=number|{slots:number;code?:string};
export const transferRoom=(ready:boolean,verified:boolean,remaining:number):TransferRoom=>!ready?0:
 !verified?{slots:0,code:'file-transfer-unverified'}:remaining<=0?{slots:0,code:'media-limit'}:remaining;

/** Extra wording for a finished restart, update or rollback. */
export function hotActionNotes(result:{noChanges?:boolean;hostRestartRequired?:boolean}){
 return {
  unchanged:result.noChanges===true?{title:'已是最新版本，桌寵未重啟',detail:'需要重啟時，請使用「背景熱重啟」'}:undefined,
  restartIde:result.hostRestartRequired===true?'部分更新要重新啟動 Antigravity 後才會生效':undefined,
 };
}

export function findTrigger(prefix:string,dismissed:readonly number[]=[]){
 for(const match of prefix.matchAll(/(^|\s)([@/])/g)){
  const start=match.index+match[1].length,query=prefix.slice(start+1);
  if(dismissed.includes(start)||query.includes('\n')||/^\s/.test(query))continue;
  return {kind:match[2]==='@'?'mention' as const:'operation' as const,start,query};
 }
}

// Follows dismissed trigger positions through one edit that ended at the caret.
export function carryDismissed({text:before,starts}:Dismissed,after:string,caret:number):Dismissed{
 const limit=Math.min(before.length,after.length);
 let suffix=after.length-caret;
 if(suffix>limit||!before.endsWith(after.slice(caret)))
  for(suffix=0;suffix<limit&&before[before.length-1-suffix]===after[after.length-1-suffix];)suffix++;
 let prefix=0;
 while(prefix<limit-suffix&&before[prefix]===after[prefix])prefix++;
 return {text:after,starts:starts.flatMap(start=>start<prefix?[start]:
  start>=before.length-suffix&&start<before.length?[start+after.length-before.length]:[])};
}

// Only text typed in the message can turn out not to be a query; the search box keeps its "not found" hint.
export const closesPicker=(inMessage:boolean,query:string,rows:readonly unknown[],failed:boolean)=>inMessage&&!failed&&!rows.length&&/\s/.test(query);

export function candidateRows(menu:string|null,query:string,rows:readonly unknown[],offerProjects:boolean):Row[]{
 if(menu==='project')return (rows as Project[]).filter(p=>p.kind!=='outside'&&p.name.toLowerCase().includes(query.toLowerCase()))
  .map(p=>({...p,disabled:p.canApply!==true}));
 if(menu==='mention'&&offerProjects&&(!query||/^(?:project|專案)$/i.test(query)))
  return [{id:'select-project',label:'專案',projectCategory:true,disabled:false},...rows as ContextItem[]];
 return rows as Row[];
}

export const firstEnabled=(rows:readonly Row[])=>rows.findIndex(row=>!('disabled' in row&&row.disabled));

export const RANGE_THROTTLE_MS=80;
export const RANGE_SETTLE_MS=250;

// Holds the local slider value until every sent value has been answered, so an older echo cannot move the thumb.
export class RangeSync{
 private pending?:number;
 private timer?:ReturnType<typeof setTimeout>;
 private hold?:ReturnType<typeof setTimeout>;
 private last=-Infinity;
 private inFlight=0;
 private dragging=false;
 constructor(private send:(value:number)=>Promise<unknown>,private release:()=>void){}
 private get busy(){return this.dragging||this.inFlight>0||this.pending!==undefined;}
 grab(){this.dragging=true;}
 change(value:number){
  this.pending=value;
  clearTimeout(this.hold);
  if(this.timer!==undefined)return;
  const wait=this.last+RANGE_THROTTLE_MS-Date.now();
  if(wait<=0)this.flush();
  else this.timer=setTimeout(()=>this.flush(),wait);
 }
 flush(){
  clearTimeout(this.timer);this.timer=undefined;
  if(this.pending===undefined)return;
  const value=this.pending;
  this.pending=undefined;this.last=Date.now();this.inFlight++;
  const done=()=>{this.inFlight--;this.rest();};
  void this.send(value).then(done,done);
 }
 commit(){this.dragging=false;this.flush();this.rest();}
 echo(){if(!this.busy){clearTimeout(this.hold);this.release();}}
 dispose(){this.flush();this.release=()=>{};clearTimeout(this.hold);}
 private rest(){
  clearTimeout(this.hold);
  if(!this.busy)this.hold=setTimeout(()=>this.release(),RANGE_SETTLE_MS);
 }
}
