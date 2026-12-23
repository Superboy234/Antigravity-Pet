// Decisions of the main process that need no Electron, kept here so they can be tested.
import {UUID,type Notice} from './core';

/** The conversation a quick chat is asked to open; nothing given means a new chat. */
export function requestedConversation(value:unknown):string|undefined{
 if(!value)return;
 if(typeof value!=='string'||!UUID.test(value))throw Error('Invalid conversation');
 return value;
}

/** The conversation a hidden quick chat turns to when it is opened again. Plain
 * opening returns to its draft; a new chat must not go to the previous conversation. */
export function composerTarget(current:string|undefined,asked:{cid?:string;fresh?:boolean},busy:boolean):string|undefined{
 return busy?current:asked.cid??(asked.fresh?undefined:current);
}

/** The notice an activity update just added. An update that only restores a known
 * state reports a change too, while the last notice is still the one before it. */
export function addedNotice(notices:Notice[],prior:string|undefined):Notice|undefined{
 const last=notices.at(-1);
 return last?.id===prior?undefined:last;
}

/** Whether a failed card reply may continue in the quick chat. An open composer,
 * hidden or not, keeps its draft, so it must already belong to that conversation. */
export function replyMayUseComposer(composer:{target?:string}|undefined,cid:string|undefined):boolean{
 return !composer||composer.target===cid;
}
