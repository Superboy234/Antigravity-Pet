import {contextBridge,ipcRenderer,webUtils} from 'electron';
// Types only: a sandboxed preload cannot load sibling modules at run time.
import type {TransferPlan} from './file-transfer';
const allowed=new Set(['state','layout','proximity','dragging','drag-cancel','outside','visibility']);
// Sent before the first frame that uses them. A frame with an unknown revision was meant for another document.
let shared:{revision:number;constants:object}|undefined;
ipcRenderer.on('pet:constants',(_,value)=>{shared=value;});
function complete(frame:unknown,revision?:number){
 if(revision===undefined)return frame;
 return shared?.revision===revision?{...shared.constants,...frame as object}:undefined;
}
function onFileTransfer(plan:(source:'drop'|'paste',hasText:boolean)=>TransferPlan,report:(value:unknown)=>void){
 let busy=false,disposed=false;
 const inComposer=(event:Event)=>event.target instanceof Element&&!!event.target.closest('.mini-input');
 const receive=async(event:ClipboardEvent|DragEvent)=>{
  if(!event.isTrusted||!inComposer(event))return;
  if(event instanceof ClipboardEvent&&!(event.target instanceof HTMLTextAreaElement))return;
  const source=event instanceof ClipboardEvent?'paste':'drop';
  const data=event instanceof ClipboardEvent?event.clipboardData:event.dataTransfer;
  const files=Array.from(data?.files??[]);
  if(!files.length)return;
  // Copied files may bring their own names as text. They are still files.
  const text=!!data?.getData('text/plain').trim()&&!files.some(file=>webUtils.getPathForFile(file));
  const planned=plan(source,text);
  if(!planned.intercept){if(planned.code)report({busy:false,items:[],code:planned.code});return;}
  event.preventDefault();
  if(busy)return;
  const slots=Math.max(0,Math.min(5,planned.slots));
  if(!slots){if(planned.code)report({busy:false,items:[],code:planned.code});return;}
  busy=true;
  report({busy:true});
  const items=[];
  let code=files.length>slots?'media-limit':undefined;
  try{
   for(const file of files.slice(0,slots)){
    if(disposed)return;
    if(file.size>20*1024*1024){code='file-too-large';continue;}
    try{
     const localPath=webUtils.getPathForFile(file);
     const value=await ipcRenderer.invoke('pet:invoke','attach-transfer',localPath?{source,path:localPath}:{
      source,name:file.name,mimeType:file.type,bytes:new Uint8Array(await file.arrayBuffer()),
     });
     if(value.item)items.push(value.item);
     else code=value.code;
    }catch{code='attachment-unavailable';}
   }
  }finally{
   busy=false;
   if(!disposed)report({busy:false,items,code});
  }
 };
 const dragOver=(event:DragEvent)=>{
  if(event.isTrusted&&inComposer(event)&&event.dataTransfer?.types.includes('Files')){
   event.preventDefault();
   // A refusal with a reason still accepts the drop, so that receive() can show it.
   const {slots,code}=plan('drop',false);
   event.dataTransfer.dropEffect=slots>0||code?'copy':'none';
  }
 };
 document.addEventListener('dragover',dragOver,true);
 document.addEventListener('drop',receive,true);
 document.addEventListener('paste',receive,true);
 return ()=>{
  disposed=true;
  document.removeEventListener('dragover',dragOver,true);
  document.removeEventListener('drop',receive,true);
  document.removeEventListener('paste',receive,true);
 };
}
contextBridge.exposeInMainWorld('pet',{
 // Local paths may only come from a trusted drop or paste, handled above.
 invoke:(operation:string,payload?:unknown)=>operation==='attach-transfer'?Promise.reject(Error('Unsupported operation')):ipcRenderer.invoke('pet:invoke',operation,payload),
 onFileTransfer,
 on:(name:string,callback:(value:unknown)=>void)=>{if(!allowed.has(name))throw Error('Unsupported event');const handler=(_:unknown,value:unknown,revision?:number)=>{const next=name==='state'?complete(value,revision):value;if(name!=='state'||next!==undefined)callback(next);};ipcRenderer.on('pet:'+name,handler);return()=>ipcRenderer.removeListener('pet:'+name,handler);}
});
