// Decisions of the main process that need no Electron, kept here so they can be tested.
import {UUID} from './core';

/** The conversation a quick chat is asked to open; nothing given means a new chat. */
export function requestedConversation(value:unknown):string|undefined{
 if(!value)return;
 if(typeof value!=='string'||!UUID.test(value))throw Error('Invalid conversation');
 return value;
}
