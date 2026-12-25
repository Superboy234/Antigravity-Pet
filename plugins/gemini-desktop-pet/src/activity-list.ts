// Which conversations the card window shows, and in what order. State and inputs in, a list out.
import {activities,activityAt,conversationTitle,ERROR_TTL,type Activity,type Conversation,type PetState} from './core';
import type {QuestionView} from './bridge';

const WAITING_TTL=24*3600*1000;
const REVIEW_TTL=7*24*3600*1000;
export interface ActivityItem {
 cid:string;status:Activity;title:string;caption:string;count:number;tool?:string;question?:QuestionView;answering:boolean;opening:boolean;
}
export interface ActivityInputs {
 /** The conversation whose state the pet shows; it leads its priority. */
 primary?:string;
 cap:{questionAnswer:boolean;permissionAnswer:boolean};
 questions:ReadonlyMap<string,QuestionView>;
 /** The question last answered per conversation, by id. It is not offered twice. */
 attempted:ReadonlyMap<string,string>;
 answering:ReadonlySet<string>;
 dismissed:ReadonlyMap<string,unknown>;
 completedTools:ReadonlyMap<string,string>;
 opening?:string;
}
export function listActivities(state:PetState,input:ActivityInputs,now=Date.now()):ActivityItem[]{
 const all=activities(state);
 if(!all.length)return [];
 const {primary,cap,questions,attempted}=input;
 const isAvailable=(question:QuestionView)=>question.permissionTarget!==undefined?cap.permissionAnswer:cap.questionAnswer;
 const validQuestion=(cid:string,status:Activity)=>{
  const offered=questions.get(cid);
  return offered&&isAvailable(offered)&&status!=='unknown'&&attempted.get(cid)!==offered.id?offered:undefined;
 };
 const unreadNoticeCids=new Set(state.notices.map(n=>n.cid));
 // Match Codex activity filtering: keep only waiting (permission/question), active running,
 // recent errors, and unread completions; drop all historical idle and stale unknown conversations.
 const candidates:Array<{conversation:Conversation;priority:number;question?:QuestionView}>=[];
 for(const c of all){
  if(c.state==='idle')continue;
  const q=validQuestion(c.cid,c.state);
  if(!q&&input.dismissed.has(c.cid))continue;
  if(q?.permissionTarget!==undefined){
   candidates.push({conversation:c,priority:0,question:q});
  }else if(q){
   candidates.push({conversation:c,priority:1,question:q});
  }else if(c.state==='waiting'&&now-activityAt(c)<=WAITING_TTL){
   candidates.push({conversation:c,priority:1});
  }else if(c.state==='error'&&now-c.at<=ERROR_TTL&&((c.attentionAt??c.at)>(c.handledAt??0)||c.unread||unreadNoticeCids.has(c.cid))){
   candidates.push({conversation:c,priority:2});
  }else if(c.state==='working'||c.state==='thinking'){
   candidates.push({conversation:c,priority:3});
  }else if(c.state==='done'&&(c.unread||unreadNoticeCids.has(c.cid))&&now-c.at<=REVIEW_TTL){
   candidates.push({conversation:c,priority:4});
  }
 }
 candidates.sort((a,b)=>{
  if(a.priority!==b.priority)return a.priority-b.priority;
  if(a.conversation.cid===primary&&b.conversation.cid!==primary)return -1;
  if(b.conversation.cid===primary&&a.conversation.cid!==primary)return 1;
  return b.conversation.at-a.conversation.at;
 });
 const count=candidates.length;
 return candidates.map(({conversation,question})=>{
  const {cid,state:status}=conversation;
  return {cid,status,title:conversationTitle(cid,conversation.title)??'未命名對話',caption:conversation.caption,count,
   tool:status==='thinking'||status==='working'?input.completedTools.get(cid):undefined,
   question,answering:input.answering.has(cid),opening:input.opening===cid};
 });
}
