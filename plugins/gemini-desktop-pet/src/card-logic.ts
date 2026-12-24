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
    ...items.filter(item=>!item.question&&!isDismissed(dismissed,item)),
  ];
}

export const isDismissed=(dismissed:Record<string,string>,item:ActivityLike)=>dismissed[item.cid]===activitySignature(item);

// Dismissed cards by conversation. This only bridges the time until the main
// process drops the card: once the conversation is gone from the list or shows
// something else, a later card is a new alert even if it looks the same.
export function dismissedAfter(dismissed:Record<string,string>,items:readonly ActivityLike[],dismiss?:ActivityLike):Record<string,string>{
  if(dismiss)return {...dismissed,[dismiss.cid]:activitySignature(dismiss)};
  const kept=Object.entries(dismissed).filter(([cid,signature])=>
    items.some(item=>item.cid===cid&&activitySignature(item)===signature));
  return kept.length===Object.keys(dismissed).length?dismissed:Object.fromEntries(kept);
}

/** Changes whenever rows swap places or show other text, never because a broadcast cloned them. */
export const rowsKey=(items:readonly (ActivityLike&{title?:string})[],notices:readonly {id:string;title?:string;caption?:string}[])=>
  JSON.stringify([items.map(item=>[item.cid,item.title,activitySignature(item)]),notices.map(n=>[n.id,n.title,n.caption])]);

// The activity on the front card. The conversation being replied to stays in
// front so that a new order does not take its text box away mid-word; only a
// question or permission request, which always comes first, takes over.
export function frontActivity<T extends ActivityLike>(activities:readonly T[],replyCid:string|null):T|undefined{
  if(activities[0]?.question)return activities[0];
  return activities.find(item=>item.cid===replyCid)??activities[0];
}

export type ExpandTarget='notifications'|'stack'|'none';

// The collapsed card stack: how many unique items it holds and what expanding
// it opens. Broadcasts to a collapsed card window carry only noticeCount; the
// notices themselves arrive once the panel is open, so only those can be
// matched against the activity cards by conversation. The activity list goes
// first: nothing else opens it, while the notices also have the bell.
export function cardStack(activities:readonly ActivityLike[],noticeCids:readonly string[],noticeCount:number):{total:number;expand:ExpandTarget}{
  const seen=new Set(activities.map(item=>item.cid));
  let total=activities.length;
  for(const cid of noticeCids){
    if(!seen.has(cid)){
      seen.add(cid);
      total++;
    }
  }
  return {total,expand:activities.length>1&&!activities[0].question?'stack':noticeCount>0?'notifications':'none'};
}

// Whether the expanded activity list takes the place of the front card.
// `covered` is true while the mini chat, the menu or the notice list is shown.
// Its rows have no answer buttons, so a question or permission card stays in front.
export function expandedStackShown(stackExpanded:boolean,activities:readonly ActivityLike[],covered:boolean):boolean{
  return !covered&&stackExpanded&&activities.length>1&&!activities[0].question;
}

export interface ListScroll {
  list:'notices'|'activities'|null;
  top:number;
}

// How far the list on screen is scrolled. Scroll events pass `top`; a list that
// has just been shown starts at the top without sending one.
export function trackListScroll(previous:ListScroll,list:ListScroll['list'],top?:number):ListScroll{
  return {list,top:top??(previous.list===list?previous.top:0)};
}

// Swipe attributes of the front activity card. A permission card cannot be
// swiped away, so swipe state must never hide it or drop its glass rect.
export function frontCardSwipeAttrs(swipe:{swiping:boolean;exiting:boolean},isPermission:boolean){
  const exiting=!isPermission&&swipe.exiting;
  return {
    'data-glass-id':exiting?undefined:'activity-front',
    'data-swiping':!isPermission&&swipe.swiping?'true':undefined,
    'data-dismissing':exiting?'true':undefined,
  };
}

export interface ReplyDraft {
  text:string;
  error:string;
  sending:boolean;
  /** A send of these words whose result is unknown. They may have arrived already. */
  unconfirmed?:{operationId:string;text:string};
}

export interface ReplyState {
  cid:string|null;
  drafts:Record<string,ReplyDraft>;
}

export type ReplyAction=
  |{type:'open'|'close'|'discard'|'send'|'sent';cid:string}
  |{type:'edit';cid:string;text:string}
  |{type:'failed';cid:string;error:string;operationId?:string};

export const noReplies:ReplyState={cid:null,drafts:{}};
export const emptyReply:ReplyDraft={text:'',error:'',sending:false};

/** The unconfirmed send that sending this draft would repeat. Other words are a new message. */
export const retryOf=(draft:ReplyDraft):string|undefined=>
  draft.unconfirmed?.text===draft.text.trim()?draft.unconfirmed.operationId:undefined;

// Inline replies, one draft per conversation. `cid` is the conversation whose
// reply box is open. A draft and its send result never leave their conversation:
// what the box shows is always what was written for the conversation it sends to.
// 'close' puts the box away and keeps what was typed; only 'discard', the user's
// own choice, or a confirmed send drops it. A reply that is still being sent
// outlives both. Only 'open' ever opens a box: a reply that cannot be delivered
// shows its error on the card until then.
export function replyReducer(state:ReplyState,action:ReplyAction):ReplyState{
  const {cid}=action;
  const draft=state.drafts[cid];
  const put=(next:ReplyDraft):ReplyState=>({...state,drafts:{...state.drafts,[cid]:next}});
  const leave=(drafts:ReplyState['drafts']):ReplyState=>({cid:state.cid===cid?null:state.cid,drafts});
  switch(action.type){
    case 'open':return {...state,cid};
    case 'edit':return put({...draft,text:action.text,error:'',sending:false});
    case 'send':return put({...(draft??emptyReply),error:'',sending:true});
    case 'failed':return draft?.sending?put({...draft,error:action.error,sending:false,
      ...(action.operationId?{unconfirmed:{operationId:action.operationId,text:draft.text.trim()}}:{})}):state;
    case 'close':
    case 'discard':
    case 'sent':{
      if(action.type==='sent'&&!draft?.sending)return state;
      if(action.type!=='sent'&&draft?.sending||action.type==='close'&&draft?.text.trim())return leave(state.drafts);
      const {[cid]:_,...drafts}=state.drafts;
      return leave(drafts);
    }
  }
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
