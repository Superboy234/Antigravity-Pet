export interface ActivityLike {
  cid:string;
  status:string;
  tool?:string;
  caption?:string;
  question?:{id:string};
}

export function activitySignature(item:ActivityLike):string{
  return [item.status,item.tool??'',item.caption??'',item.question?.id??''].join('|');
}

export function listVisibleActivities<T extends ActivityLike>(items:readonly T[],dismissed:Record<string,string>):T[]{
  return [
    ...items.filter(item=>item.question),
    ...items.filter(item=>!item.question&&dismissed[item.cid]!==activitySignature(item)),
  ];
}

// The local map only hides a card until main stops listing it; afterwards main alone decides.
export function pruneDismissed(dismissed:Record<string,string>,items:readonly ActivityLike[]):Record<string,string>{
  const kept=Object.entries(dismissed).filter(([cid])=>items.some(item=>item.cid===cid));
  return kept.length===Object.keys(dismissed).length?dismissed:Object.fromEntries(kept);
}

export const questionKeys=(items:readonly ActivityLike[])=>items.flatMap(item=>item.question?[item.cid+'|'+item.question.id]:[]);

/** A question the user has not seen yet always returns the stack to its own card. */
export const hasNewQuestion=(items:readonly ActivityLike[],seen:readonly string[])=>questionKeys(items).some(key=>!seen.includes(key));

/** Changes whenever rows swap places or show other text, never because a broadcast cloned them. */
export const rowsKey=(items:readonly (ActivityLike&{title?:string})[],notices:readonly {id:string;title?:string;caption?:string}[])=>
  JSON.stringify([items.map(item=>[item.cid,item.title,activitySignature(item)]),notices.map(n=>[n.id,n.title,n.caption])]);

// A pending question wins over an open reply, except in the list, where its row stays visible.
export function replyTarget<T extends ActivityLike>(visible:readonly T[],replyCid:string|null,listed=false):T|undefined{
  if(!replyCid||!listed&&visible.some(item=>item.question))return undefined;
  return visible.find(item=>item.cid===replyCid);
}

export function withDraft(drafts:Record<string,string>,cid:string,text:string):Record<string,string>{
  if((drafts[cid]??'')===text)return drafts;
  const {[cid]:_,...rest}=drafts;
  return text?{...rest,[cid]:text}:rest;
}

export function expandTarget(activityCount:number,noticeCount:number):'activities'|'notices'|undefined{
  if(activityCount>1)return 'activities';
  return noticeCount>0?'notices':undefined;
}

const WHEEL_WINDOW_MS=180;
const WHEEL_THRESHOLD_PX=32;

export interface WheelGesture {
  delta:number;
  lastAt:number;
  scrolled:boolean;
}

export const newWheelGesture=():WheelGesture=>({delta:0,lastAt:0,scrolled:false});

// Accumulates >=32px within 180ms. A gesture that scrolled the list never collapses it.
export function stepWheel(gesture:WheelGesture,deltaY:number,now:number,open:boolean,scrollTop:number):'expand'|'collapse'|undefined{
  if(now-gesture.lastAt>WHEEL_WINDOW_MS){
    gesture.delta=0;
    gesture.scrolled=false;
  }else if(Math.sign(deltaY)!==Math.sign(gesture.delta)){
    gesture.delta=0;
  }
  gesture.lastAt=now;
  if(open&&scrollTop>0)gesture.scrolled=true;
  if(gesture.scrolled){
    gesture.delta=0;
    return undefined;
  }
  gesture.delta+=deltaY;
  const result=!open&&gesture.delta>=WHEEL_THRESHOLD_PX?'expand'
    :open&&gesture.delta<=-WHEEL_THRESHOLD_PX?'collapse'
    :undefined;
  if(result)gesture.delta=0;
  return result;
}
