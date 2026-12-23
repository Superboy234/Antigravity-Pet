export type Activity = 'idle'|'thinking'|'working'|'waiting'|'done'|'error'|'unknown';
import type {QuestionView} from './bridge';
export interface NoticeTarget {cid:string;title?:string;}
export interface NativeActivityObservation {cid:string;question?:QuestionView;source:'native-summary';observedAt:number;present:boolean;state:'working'|'waiting'|'idle'|'unknown'|'error';mode:string;backgroundTaskCount?:number;terminationReason?:'error'|'canceled';title?:string;noticeTarget?:NoticeTarget;}
export interface PetEvent { version:1; id:string; cid:string; at:number; event:string; source:'hook'|'public-transcript'|'visible-ui'; public?:string; tool?:string; title?:string; fullyIdle?:boolean; error?:boolean;publicReset?:boolean;turnStarted?:boolean;lateTerminal?:boolean;recovered?:boolean; }
export interface Conversation { cid:string; state:Activity; at:number; source:string; title:string; answer:string; caption:string; draft:string; unread:boolean; dismissedAt:number; attentionAt?:number;handledAt?:number;lifecycleAt?:number;lifecycleId?:string; progressAt?:number; visibleAt?:number; waitClearedAt?:number; nativeObservedAt?:number; nativeBlocked?:boolean;history:Array<{at:number; text:string; source:string}>; }
export interface Settings { visible:boolean; size:number; x?:number; y?:number; notifications:boolean; systemNotifications:boolean; reducedMotion:boolean; clickSquish:boolean; clickParticles:boolean;mini:boolean; font:string; mono:string; fontSize:number; fontOverride:boolean; excluded:string[]; character:string; notificationTypes:Activity[]; sendKey:'enter'|'ctrl-enter'; idleActions:boolean;idleFrequency:number;animationSpeed:number; }
export interface PetState { schemaVersion:3; conversations:Record<string,Conversation>; settings:Settings; seen:string[]; notices:Notice[]; trackedCid?:string; }
export interface Notice {id:string;cid:string;at:number;kind:Activity;title:string;caption:string;target?:NoticeTarget;}
export const defaults:Settings = {visible:true,size:180,notifications:true,systemNotifications:true,reducedMotion:false,clickSquish:true,clickParticles:true,mini:false,font:'"Google Sans", "Noto Sans TC", "Microsoft JhengHei UI", sans-serif',mono:'"Cascadia Code", "Microsoft JhengHei UI", monospace',fontSize:14,fontOverride:true,excluded:[],character:'gemini-purple',notificationTypes:['waiting','error','done'],sendKey:'enter',idleActions:true,idleFrequency:45,animationSpeed:1};
export const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function conversationTitle(cid:string,value:unknown){
 if(typeof value!=='string')return;
 const title=value.trim().replace(/\s+/g,' '),prefix=cid.slice(0,8).toLowerCase();
 if(title&&!UUID.test(title)&&![prefix,'對話 '+prefix,'未命名對話'].includes(title.toLowerCase()))return title.slice(0,100);
}
function updateConversationTitle(s:PetState,cid:string,value:unknown){
 const title=conversationTitle(cid,value);if(!title)return false;
 let changed=false;
 const c=s.conversations[cid];if(c&&c.title!==title){c.title=title;changed=true;}
 for(const n of s.notices)if(n.cid===cid&&n.title!==title){n.title=title;changed=true;}
 return changed;
}
export function noticeDestination(notice:Pick<Notice,'cid'|'target'>){
 return typeof notice.target?.cid==='string'&&UUID.test(notice.target.cid)?notice.target.cid:notice.cid;
}
export function noticeTitle(s:PetState,notice:Notice){
 const cid=noticeDestination(notice);
 const current=conversationTitle(cid,s.conversations[cid]?.title);
 const stored=conversationTitle(cid,notice.target?.title);
 return cid===notice.cid?current??conversationTitle(cid,notice.title)??stored:stored??current;
}
function updateNoticeTarget(s:PetState,cid:string,target:NoticeTarget|undefined){
 if(typeof target?.cid!=='string'||!UUID.test(target.cid))return false;
 const title=conversationTitle(target.cid,target.title);
 let changed=false;
 for(const notice of s.notices){
  if(notice.cid!==cid)continue;
  const stored=notice.target?.cid===target.cid?conversationTitle(target.cid,notice.target.title):undefined;
  const nextTitle=title??stored;
  if(notice.target?.cid===target.cid&&notice.target.title===nextTitle)continue;
  notice.target={cid:target.cid,...(nextTitle?{title:nextTitle}:{})};changed=true;
 }
 return changed;
}
export function reconcileNoticeMetadata(s:PetState,e:NativeActivityObservation){
 if(e?.source!=='native-summary'||e.present!==true||!UUID.test(e.cid??'')||!Number.isFinite(e.observedAt)||s.settings.excluded.includes(e.cid)||e.observedAt<(s.conversations[e.cid]?.lifecycleAt??0))return false;
 const titleChanged=updateConversationTitle(s,e.cid,e.title);
 return updateNoticeTarget(s,e.cid,e.noticeTarget)||titleChanged;
}
export function initial():PetState {return {schemaVersion:3,conversations:{},settings:{...defaults,excluded:[],notificationTypes:[...defaults.notificationTypes]},seen:[],notices:[]};}
export function migrate(input:any):PetState {
  const s=initial(); if(!input||typeof input!=='object')return s;
  if(input.schemaVersion && input.schemaVersion>3)throw Error('較新資料版本；請使用對應插件，未覆寫資料');
  const legacy=input.schemaVersion!==3;
  s.settings={...s.settings,...input.settings,excluded:Array.isArray(input.settings?.excluded)?input.settings.excluded:[]};
  for(const key of ['clickSquish','clickParticles'] as const)if(typeof s.settings[key]!=='boolean')s.settings[key]=defaults[key];
  s.settings.size=Math.min(300,Math.max(100,Number(s.settings.size)||180));
  s.settings.animationSpeed=Math.min(1.5,Math.max(.5,Number(s.settings.animationSpeed)||1));s.settings.idleFrequency=Math.min(180,Math.max(15,Number(s.settings.idleFrequency)||45));s.settings.fontSize=Math.min(28,Math.max(10,Number(s.settings.fontSize)||14));
  for(const [cid,old] of Object.entries(input.conversations??{}) as [string,any][]){
    if(!UUID.test(cid)||!old||typeof old!=='object')continue;
    const c:Conversation=s.conversations[cid]={cid,state:'unknown',at:0,source:'restored',title:'',answer:'',caption:'狀態待確認',draft:'',unread:false,dismissedAt:0,history:[],...old};
    c.draft='';
    if(c.at<1e12)c.at*=1000;
    if(legacy&&c.dismissedAt<1e12)c.dismissedAt*=1000;
    if(legacy&&old.unread===true&&['waiting','error','done'].includes(c.state)&&Number.isFinite(c.at)&&c.at>c.dismissedAt&&!s.settings.excluded.includes(cid)){
      s.notices.push({id:`legacy:${cid}:${c.at}`,cid,at:c.at,kind:c.state,title:c.title,caption:c.caption});
    }
    if(['working','thinking','waiting'].includes(old.state)) {c.state='unknown';c.caption='狀態待確認（重新連線）';}
  }
  if(legacy&&input.settings?.fontOverride!==true){s.settings.font=defaults.font;s.settings.fontOverride=true;}
  s.settings.notificationTypes=Array.isArray(input.settings?.notificationTypes)?input.settings.notificationTypes.filter((x:any)=>['waiting','error','done'].includes(x)):[...defaults.notificationTypes];
  if(legacy)s.notices=s.notices.sort((a,b)=>a.at-b.at).slice(-500);
  else if(Array.isArray(input.notices))s.notices=input.notices.filter((n:any)=>n&&typeof n.id==='string'&&UUID.test(n.cid)&&Number.isFinite(n.at)&&['waiting','error','done'].includes(n.kind)).slice(-500);
  if(UUID.test(input.trackedCid??''))s.trackedCid=input.trackedCid;
  for(const c of Object.values(s.conversations))c.unread=s.notices.some(n=>n.cid===c.cid);
  s.seen=Array.isArray(input.seen)?input.seen.slice(-2000):[];return s;
}
const kinds=new Set(['SessionStart','PreInvocation','PostInvocation','PreToolUse','PostToolUse','Stop','VisibleState','PublicProgress']);
function lifecycleState(e:PetEvent):Activity|undefined{if(e.error)return 'error';if(e.event==='Stop')return e.fullyIdle===true?'done':'working';if(e.event==='PreToolUse')return /ask_question|ask_user|request_user/i.test(e.tool??'')?'waiting':'working';if(['SessionStart','PreInvocation','PostInvocation','PostToolUse'].includes(e.event))return 'thinking';}
export function markUnconfirmed(s:PetState){let changed=false;for(const c of Object.values(s.conversations))if(['working','thinking','waiting'].includes(c.state)){c.state='unknown';c.caption='狀態待確認';changed=true;}return changed;}
export function markNativeUnconfirmed(s:PetState){let changed=false;for(const c of Object.values(s.conversations))if(c.state!=='unknown'&&(c.source==='native-summary'||c.state==='waiting'&&c.nativeBlocked)){c.state='unknown';c.caption='狀態待確認';changed=true;}return changed;}
export function reconcileNativeActivity(s:PetState,e:NativeActivityObservation,foregroundCid?:string){
 if(!e||e.source!=='native-summary'||!UUID.test(e.cid??'')||!Number.isFinite(e.observedAt)||typeof e.present!=='boolean'||!['working','waiting','idle','unknown','error'].includes(e.state)||s.settings.excluded.includes(e.cid))return false;
 const c=s.conversations[e.cid];if(e.observedAt<Math.max(c?.lifecycleAt??0,c?.visibleAt??0,c?.nativeObservedAt??0))return false;
 const titleChanged=reconcileNoticeMetadata(s,e);
 if(!c)return titleChanged;
 c.nativeObservedAt=e.observedAt;
 if(e.present&&e.state==='waiting'&&e.mode==='blocked'){
  if(!['working','thinking','waiting','unknown'].includes(c.state)||c.nativeBlocked&&c.state==='waiting')return titleChanged;
  const newLiveWait=!c.nativeBlocked&&['working','thinking'].includes(c.state);
  c.nativeBlocked=true;c.state='waiting';c.source='native-summary';c.caption='原生任務需要處理';
  if(newLiveWait){
   c.attentionAt=e.observedAt;if(foregroundCid===c.cid)c.handledAt=e.observedAt;
   addNotice(s,c,e.observedAt,`native-wait:${c.cid}:${e.observedAt}`,foregroundCid);
   updateNoticeTarget(s,e.cid,e.noticeTarget);
  }
  return true;
 }
 if(e.state==='waiting')return titleChanged;
 const cleared=!!c.nativeBlocked&&e.present&&e.state!=='unknown';
 if(cleared)delete c.nativeBlocked;
 const liveHook=['thinking','working','waiting'].includes(c.state)&&c.source==='hook';
 // Give the native source time to catch up to a recent Hook. A fresh inactive
 // snapshot can retire a missing Stop without fabricating a completion event.
 const staleHook=liveHook&&e.present&&e.state==='idle'&&e.observedAt-(c.lifecycleAt??c.at)>=15000;
 if(c.state!=='unknown'&&c.source!=='native-summary'&&!(cleared&&c.state==='waiting')&&!staleHook)return cleared||titleChanged;
 const state=e.present?e.state:'unknown',count=typeof e.backgroundTaskCount==='number'&&Number.isSafeInteger(e.backgroundTaskCount)&&e.backgroundTaskCount>0?e.backgroundTaskCount:undefined;
 const caption=state==='working'?(e.mode==='canceling'?'任務取消中':e.mode==='subagents'?'子代理執行中':e.mode==='background'?`背景任務執行中${count?'（'+count+'）':''}`:'原生任務執行中'):state==='error'?'上次執行失敗':state==='idle'?(e.terminationReason==='canceled'?'任務已取消':'原生介面顯示閒置'):e.mode==='interrupted'?'任務已中斷，狀態待確認':'狀態待確認';
 if(c.state===state&&c.caption===caption)return cleared||titleChanged;
 c.lifecycleAt??=c.at;c.state=state;c.caption=caption;c.source='native-summary';
 // Snapshot timestamps are not lifecycle clocks; no new notice/history/answer.
 if(state==='error')c.handledAt=Math.max(c.handledAt??0,c.attentionAt??c.at);
 return true;
}
/** The seen list is bounded, so a quiet conversation also remembers its own lifecycle event. */
export function alreadyApplied(s:PetState,e:PetEvent){return s.seen.includes(e.id)||s.conversations[e.cid]?.lifecycleId===e.id;}
/** Current in-memory bridge snapshots may restore an already seen lifecycle,
 * without duplicating notifications/history. An empty/new bridge proves nothing. */
export function reconcileActivity(s:PetState,e:PetEvent,foregroundCid?:string):boolean{
 if(!validEvent(e)||s.settings.excluded.includes(e.cid))return false;
 if(!alreadyApplied(s,e))return apply(s,e,foregroundCid);
 const c=s.conversations[e.cid];if(!c)return false;
 if(e.source==='hook'&&c.state==='unknown'&&e.at>=(c.lifecycleAt??0)&&e.at>(c.waitClearedAt??0)&&!e.recovered){
  const state=lifecycleState(e);if(!state)return false;if(e.publicReset===true)c.answer='';c.state=state;c.lifecycleAt=e.at;c.lifecycleId=e.id;c.source='hook';c.at=Math.max(c.at,e.at);
  c.caption=e.tool?`工具：${e.tool.slice(0,140)}`:state==='done'?(c.answer?c.answer.replace(/\s+/g,' ').slice(0,180):'工作已完成'):state==='error'?'工作發生錯誤':state==='working'?'背景執行中':'思考中';return true;
 }
 if(e.source==='visible-ui'&&['waiting','error'].includes(e.public??'')&&['working','thinking','waiting','unknown','error'].includes(c.state)&&e.at>(c.lifecycleAt??0)&&e.at>=(c.visibleAt??0)&&e.at>(c.waitClearedAt??0)&&c.state!==e.public){c.state=e.public as Activity;c.source='visible-ui';c.visibleAt=e.at;c.caption=c.state==='waiting'?'原介面顯示需要處理':'原介面顯示錯誤';return true;}
 return false;
}
export function validEvent(e:any):e is PetEvent {return !!e&&e.version===1&&typeof e.id==='string'&&e.id.length<=100&&typeof e.cid==='string'&&UUID.test(e.cid)&&Number.isFinite(e.at)&&kinds.has(e.event)&&['hook','public-transcript','visible-ui'].includes(e.source)&&(e.public===undefined||typeof e.public==='string')&&(e.tool===undefined||typeof e.tool==='string')&&(e.title===undefined||typeof e.title==='string')&&(e.source!=='public-transcript'||e.event==='PublicProgress')&&(e.source!=='visible-ui'||e.event==='VisibleState');}
function addNotice(s:PetState,c:Conversation,at:number,id:string,foregroundCid?:string,kind=c.state,caption=c.caption){
 if(!['done','error','waiting'].includes(kind)||foregroundCid===c.cid||!s.settings.notifications||!s.settings.notificationTypes.includes(kind)||s.notices.some(n=>n.id===id))return;
 s.notices.push({id,cid:c.cid,at,kind,title:c.title,caption});
 if(s.notices.length>500){const dropped=s.notices.shift()!;const older=s.conversations[dropped.cid];if(older)older.unread=s.notices.some(n=>n.cid===dropped.cid);}
 c.unread=true;
}
export function apply(s:PetState,e:PetEvent,foregroundCid?:string):boolean {
  if(!validEvent(e)||alreadyApplied(s,e)||s.settings.excluded.includes(e.cid))return false;
  const old=s.conversations[e.cid];
  if(old&&e.source==='hook'&&e.at<(old.lifecycleAt??old.at)){
   if(e.lateTerminal!==true||e.event!=='Stop'||e.fullyIdle!==true&&e.error!==true)return false;
   s.seen=[...s.seen,e.id].slice(-2000);
   const kind=e.error?'error':'done',caption=e.error?'工作發生錯誤':'工作已完成';
   old.history=[...old.history,{at:e.at,text:caption,source:e.source}].sort((a,b)=>a.at-b.at).slice(-40);
   addNotice(s,old,e.at,e.id,foregroundCid,kind,caption);
   return true;
  }
  if(e.source==='public-transcript'&&(!old||e.at<=(old.progressAt??0)||e.at<(old.lifecycleAt??0)))return false;
 if(e.source==='visible-ui'&&e.public==='wait-cleared'){
  if(!old||old.nativeBlocked||!['thinking','working','waiting','unknown'].includes(old.state)||
     e.at<=Math.max(old.lifecycleAt??0,old.visibleAt??0,old.nativeObservedAt??0))return false;
  old.visibleAt=e.at;old.waitClearedAt=e.at;old.source='visible-ui';
  old.state='unknown';old.caption='狀態待確認';s.seen=[...s.seen,e.id].slice(-2000);
  return true;
 }
  // A UI observation never overrides a newer/equal official observation.
  if(e.source==='visible-ui'&&(!old||!['working','thinking','waiting','unknown','error'].includes(old.state)||e.at<=Math.max(old.lifecycleAt??0,old.visibleAt??0)||!['waiting','error'].includes(e.public??'')))return false;
  s.seen.push(e.id);s.seen=s.seen.slice(-2000);
  const c=s.conversations[e.cid]??={cid:e.cid,state:'idle',at:0,source:e.source,title:'',answer:'',caption:'',draft:'',unread:false,dismissedAt:0,history:[]};
  const previous=c.state;
  if(e.source==='public-transcript'){c.progressAt=e.at;if(!e.public||e.public===c.answer)return false;c.answer=e.public.slice(0,32000);c.caption=c.answer.replace(/\s+/g,' ').slice(0,180);c.at=Math.max(c.at,e.at);for(const n of s.notices)if(n.cid===c.cid&&n.at===(c.lifecycleAt??0)&&n.kind===c.state)n.caption=c.caption;return true;}
  if(e.source==='hook'){c.lifecycleAt=e.at;c.lifecycleId=e.id;if(e.publicReset===true)c.answer='';}else c.visibleAt=e.at;
  if(e.source==='hook'){
   const next=lifecycleState(e);
   if(e.recovered&&next!=='done'&&next!=='error'){
    c.state='unknown';c.source='hook';c.caption='狀態待確認';c.at=Math.max(c.at,e.at);
    return true;
   }
   if(e.event==='PreInvocation'||next==='done'||next==='error')delete c.nativeBlocked;
   if(next)c.state=c.nativeBlocked?'waiting':next;
  }
  if(e.event==='VisibleState') {if(e.public==='waiting')c.state='waiting';else if(e.public==='error')c.state='error';else return false;}
  if(e.error)c.state='error';c.at=Math.max(c.at,e.at);c.source=e.source;
  if(e.title)updateConversationTitle(s,e.cid,e.title);
  if(e.public&&e.event!=='VisibleState')c.answer=e.public.slice(0,32000);
  c.caption=c.nativeBlocked&&c.state==='waiting'?'原生任務需要處理':e.event==='VisibleState'?(c.state==='waiting'?'原介面顯示需要處理':'原介面顯示錯誤'):
    e.event==='Stop'&&e.fullyIdle!==true&&!e.error?'背景執行中':
    e.tool?`工具：${e.tool.slice(0,140)}`:e.public?e.public.replace(/\s+/g,' ').slice(0,180):c.state==='done'?'工作已完成':c.state==='error'?'工作發生錯誤':'思考中';
  if(['error','waiting'].includes(c.state)&&previous!==c.state){c.attentionAt=e.at;if(foregroundCid===c.cid)c.handledAt=e.at;}
  if(previous!==c.state)addNotice(s,c,e.at,e.id,foregroundCid);
  if(e.source==='hook'&&['working','thinking'].includes(c.state)){
   const tracked=s.trackedCid?s.conversations[s.trackedCid]:undefined;
   // A tracked task whose state is only unconfirmed keeps its place.
   if(!tracked||['done','error','idle'].includes(tracked.state)||s.settings.excluded.includes(tracked.cid))s.trackedCid=c.cid;
  }
  c.history=[...c.history,{at:e.at,text:c.caption,source:e.source}].slice(-40);return true;
}
/** A reconnect replays missed events. Old results stay in the list only, and a wait must still be open. */
export function toastExpired(s:PetState,notice:Notice,now=Date.now()){
 if(notice.kind!=='waiting')return now-notice.at>60000;
 const current=s.conversations[notice.cid]?.state;
 return current!==undefined&&!['waiting','unknown'].includes(current);
}
export function notificationIds(s:PetState,cid:string){return s.notices.filter(n=>n.cid===cid).map(n=>n.id);}
export function acknowledge(s:PetState,cid:string,ids:string[]){const selected=new Set(ids);const cleared=s.notices.filter(n=>n.cid===cid&&selected.has(n.id));const current=s.conversations[cid];if(current&&cleared.length)current.handledAt=Math.max(current.handledAt??0,...cleared.map(n=>n.at));s.notices=s.notices.filter(n=>n.cid!==cid||!selected.has(n.id));const c=s.conversations[cid];if(c)c.unread=s.notices.some(n=>n.cid===cid);}
/** An explicit dismissal, or seeing the conversation in the App, settles what it shows now but not anything newer. */
export function markHandled(s:PetState,cid:string){
 const c=s.conversations[cid];if(!c||!['waiting','error'].includes(c.state))return false;
 const at=Math.max(c.at,c.attentionAt??0);
 if(at<=(c.handledAt??0))return false;
 c.handledAt=at;return true;
}
export function acknowledgeViewed(s:PetState,cid:string,at:number){
 const seen=new Map<string,string[]>();
 for(const n of s.notices)if(noticeDestination(n)===cid&&n.at<=at)seen.set(n.cid,[...seen.get(n.cid)??[],n.id]);
 for(const [source,ids] of seen)acknowledge(s,source,ids);
 const c=s.conversations[cid];
 // Without notifications there is no notice to clear, yet an unseen error would still hold the pet.
 return !!c&&Math.max(c.at,c.attentionAt??0)<=at&&markHandled(s,cid)||seen.size>0;
}
/** state is the last known one; an uncertain spell in between is not a change. */
export interface ActivityDismissal {at:number;state:Activity;}
export function dismissActivity(s:PetState,cid:string,now=Date.now()):ActivityDismissal{
 const c=s.conversations[cid];
 const ids=notificationIds(s,cid);
 if(ids.length)acknowledge(s,cid,ids);
 markHandled(s,cid);
 return {at:Math.max(now,c?.at??0,c?.attentionAt??0),state:c?.state??'unknown'};
}
/** A native wait never advances at, and one first seen from an unknown state has no attentionAt either. */
export const activityAt=(c:Conversation)=>c.state==='waiting'?Math.max(c.at,c.attentionAt??0):c.at;
/** Call after every update of c. A dismissed card returns for a new turn or a new wait, error or result, not for each step of the same turn. */
export function dismissalEnds(c:Conversation,dismissal:ActivityDismissal,turnStarted=false){
 if(turnStarted)return true;
 const previous=dismissal.state;
 if(c.state==='unknown')return false;
 dismissal.state=c.state;
 if(['waiting','error','done'].includes(c.state))
  return c.state!==previous||c.state!=='done'&&(c.attentionAt??0)>dismissal.at;
 // Work after a settled turn is a new one, even without its start hook. A hook error can be a failed step in the middle of a turn.
 return ['working','thinking'].includes(c.state)&&(['done','idle'].includes(previous)||previous==='error'&&c.source==='native-summary');
}
export function pruneByConversation(s:PetState,...maps:Map<string,unknown>[]){
 for(const map of maps)for(const cid of map.keys())if(!s.conversations[cid])map.delete(cid);
}
const THINKING_EXPIRY=3600000,WORKING_EXPIRY=2*3600000;
/** For periods without native activity reads, when nothing else can retire a turn whose Stop never arrived.
 * Kept out of reconcileActivity: a bridge replay restores the old state, and callers expire it again. */
export function expireStaleActivity(s:PetState,now=Date.now()){
 let changed=false;
 for(const c of Object.values(s.conversations)){
  const limit=c.source!=='hook'?undefined:c.state==='thinking'?THINKING_EXPIRY:c.state==='working'?WORKING_EXPIRY:undefined;
  if(limit===undefined||now-Math.max(c.at,c.lifecycleAt??0,c.progressAt??0)<=limit)continue;
  c.state='unknown';c.caption='狀態待確認';changed=true;
 }
 return changed;
}
export function pruneConversations(s:PetState,now=Date.now()){
 const pinned=new Set(s.notices.flatMap(n=>[n.cid,noticeDestination(n)]));
 if(s.trackedCid)pinned.add(s.trackedCid);
 const inactive=Object.values(s.conversations).filter(c=>!pinned.has(c.cid)&&
  (['idle','done','error'].includes(c.state)||c.state==='unknown'&&now-c.at>86400000)).sort((a,b)=>b.at-a.at);
 for(const c of inactive.slice(256))delete s.conversations[c.cid];
}
const rank:Record<Activity,number>={waiting:0,error:1,working:2,thinking:2,unknown:3,done:4,idle:5};
export function activities(s:PetState):Conversation[]{return Object.values(s.conversations).filter(c=>!s.settings.excluded.includes(c.cid)).sort((a,b)=>rank[a.state]-rank[b.state]||b.at-a.at);}
export const ERROR_TTL=3600000;
const unhandled=(c:Conversation)=>(c.attentionAt??c.at)>(c.handledAt??0);
export const attentionNeeded=(c:Conversation,now=Date.now())=>c.state==='waiting'||c.state==='error'&&now-c.at<=ERROR_TTL&&unhandled(c);
/** When the next error stops needing attention by age alone. */
export function errorExpiry(s:PetState,now=Date.now()){
 let next:number|undefined;
 for(const c of Object.values(s.conversations))
  if(c.state==='error'&&attentionNeeded(c,now)&&!s.settings.excluded.includes(c.cid))next=Math.min(next??Infinity,c.at+ERROR_TTL);
 return next;
}
export function preferred(s:PetState,all=activities(s),now=Date.now()):Conversation|undefined{
 const urgent=all.find(c=>attentionNeeded(c,now)&&unhandled(c));
 if(urgent)return urgent;
 // An unconfirmed target must not hide work that is known to be running.
 for(const states of [['working','thinking'],['unknown']]){
  const candidates=all.filter(c=>states.includes(c.state));
  if(candidates.length)return candidates.find(c=>c.cid===s.trackedCid)??candidates[0];
 }
 return all.find(c=>c.state!=='error');
}
// Keep this projection local to a synchronous update. Conversation objects are mutable.
export function activitySummary(s:PetState,now=Date.now()){
 const all=activities(s);
 const active=all.filter(row=>['thinking','working','waiting','unknown'].includes(row.state));
 // Unknown activities have a card but do not prevent the pet's idle actions.
 const activeCount=active.reduce((count,row)=>row.state==='unknown'?count:count+1,0);
 const needsAttention=all.some(row=>attentionNeeded(row,now));
 return {primary:preferred(s,all,now),active,activeCount,needsAttention};
}
export interface ActionSpec {frames:number[];fps:number;loop:boolean;blinkFrame?:number;durationMs?:number;frameDurationsMs?:number[];motion?:'breathe'|'think'|'work'|'wait'|'done'|'error'|'drag'|'wave'|'celebrate'|'stretch'|'look';}
import {validHitRegions,type HitRegion} from './companion/presentation';
export interface Character { hitRegions?:HitRegion[]; apiVersion:1|2; id:string;name:string;image:string;atlases?:Array<{image:string;width:number;height:number}>;frameSources?:Array<{atlas:number;rect:[number,number,number,number]}>;columns:number;rows:number;cellWidth:number;cellHeight:number;rects?:[number,number,number,number][];anchor:[number,number];hitbox:[number,number,number,number];actions:Record<string,ActionSpec>;fallback:string; }
export function validateCharacter(c:Character):void {
  if(c.hitRegions!==undefined&&!validHitRegions(c.hitRegions))throw Error('角色互動區域不合法');
  if(!Array.isArray(c.anchor)||c.anchor.length!==2||c.anchor.some(x=>!Number.isFinite(x)||x<0||x>1))throw Error('角色錨點不合法');
  if(![1,2].includes(c.apiVersion)||typeof c.id!=='string'||!/^[a-z0-9-]+$/.test(c.id)||typeof c.name!=='string'||!/^assets\/[a-zA-Z0-9_./-]+\.(png|webp)$/.test(c.image)||c.image.includes('..'))throw Error('角色格式或資產路徑不合法');
  if(!Number.isInteger(c.columns)||!Number.isInteger(c.rows)||c.columns<1||c.rows<1||c.columns*c.rows>1024||
     ![c.cellWidth,c.cellHeight].every(n=>Number.isFinite(n)&&n>=1))throw Error('角色圖集尺寸不合法');
  if(!c.actions||!Object.hasOwn(c.actions,c.fallback)||!Array.isArray(c.hitbox)||c.hitbox.length!==4||c.hitbox.some(x=>!Number.isFinite(x)||x<0||x>1))throw Error('缺少角色回退或命中區域');
  if(c.columns*c.cellWidth>8192||c.rows*c.cellHeight>8192)throw Error('圖集像素尺寸過大');
  if(c.rects&&(c.rects.length!==c.columns*c.rows||c.rects.some(r=>r.length!==4||r.some(x=>!Number.isFinite(x))||r[0]<0||r[1]<0||r[2]<=0||r[3]<=0||r[0]+r[2]>c.columns*c.cellWidth+1||r[1]+r[3]>c.rows*c.cellHeight+1)))throw Error('角色影格裁切不合法');
  if(c.apiVersion===2){if(!Array.isArray(c.atlases)||!c.atlases.length||c.atlases.length>16||!Array.isArray(c.frameSources)||!c.frameSources.length||c.frameSources.length>1024)throw Error('多圖集角色資料不合法');for(const a of c.atlases)if(!/^assets\/[a-zA-Z0-9_./-]+\.(png|webp)$/.test(a.image)||a.image.includes('..')||![a.width,a.height].every(n=>Number.isInteger(n)&&n>0&&n<=8192))throw Error('多圖集資產不合法');for(const f of c.frameSources){const a=c.atlases[f.atlas];if(!Number.isInteger(f.atlas)||!a||!Array.isArray(f.rect)||f.rect.length!==4||f.rect.some(n=>!Number.isFinite(n))||f.rect[0]<0||f.rect[1]<0||f.rect[2]<=0||f.rect[3]<=0||f.rect[0]+f.rect[2]>a.width||f.rect[1]+f.rect[3]>a.height)throw Error('多圖集影格超出範圍');}}
  const count=c.apiVersion===2?c.frameSources!.length:c.columns*c.rows;
  for(const [id,a] of Object.entries(c.actions)){if(!/^[a-z][a-z0-9-]{0,40}$/.test(id)||!Array.isArray(a.frames)||!a.frames.length||a.frames.some(n=>!Number.isInteger(n)||n<0||n>=count)||!Number.isFinite(a.fps)||a.fps<1||a.fps>30||typeof a.loop!=='boolean')throw Error('角色動作不合法');if(a.blinkFrame!==undefined&&(!Number.isInteger(a.blinkFrame)||a.blinkFrame<0||a.blinkFrame>=count))throw Error('眨眼影格不合法');if(a.frameDurationsMs!==undefined&&(!Array.isArray(a.frameDurationsMs)||a.frameDurationsMs.length!==a.frames.length||a.frameDurationsMs.some(n=>!Number.isFinite(n)||n<16||n>10000)||a.frameDurationsMs.reduce((sum,n)=>sum+n,0)>60000))throw Error('逐格時間不合法');if(a.durationMs!==undefined&&(!Number.isFinite(a.durationMs)||a.durationMs<100||a.durationMs>10000))throw Error('動作時長不合法');}
}
export type ActionRequest={played:true}|{played:false;reason:string};
export class ActionScheduler {
  activity:Activity='idle';current?:{id:string;until:number;instance:number};private sequence=0;private speed=1;
  constructor(public character:Character,speed=1){this.speed=speed;}
  setSpeed(speed:number,now=Date.now()){if(!Number.isFinite(speed)||speed<.5||speed>1.5)throw Error('動畫速度不合法');if(this.current&&this.current.until>now)this.current.until=now+(this.current.until-now)*this.speed/speed;this.speed=speed;}
  setActivity(state:Activity){this.activity=state;if(state==='waiting'||state==='error')this.current=undefined;}
  listActions(){return Object.keys(this.character.actions);}
  refusal(now=Date.now()):string|undefined{this.resolve(now);return ['waiting','error'].includes(this.activity)?'優先顯示待處理狀態':this.current?'特殊動作播放中':undefined;}
  playAction(id:string,now=Date.now()) {const result=this.requestAction(id,now);if(!result.played)throw Error(result.reason);}
  /** Being refused is ordinary; only an action the character never declared throws. */
  requestAction(id:string,now=Date.now()):ActionRequest{if(!Object.hasOwn(this.character.actions,id))throw Error('角色未宣告此動作');const reason=this.refusal(now);if(reason)return {played:false,reason};const a=this.character.actions[id];this.current={id,until:now+Math.min(10000,a.durationMs??a.frameDurationsMs?.reduce((sum,n)=>sum+n,0)??a.frames.length/a.fps*1000)/this.speed,instance:++this.sequence};return {played:true};}
  resolve(now=Date.now()){if(this.current&&this.current.until<=now)this.current=undefined;const id=this.current?.id??(this.activity==='unknown'?'idle':this.activity);return this.character.actions[id]?id:this.character.fallback;}
}
