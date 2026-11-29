import {contextBridge,ipcRenderer,webUtils} from 'electron';
const allowed=new Set(['state','layout','proximity','dragging','drag-cancel','outside','visibility']);
function onFileTransfer(capacity:(source:'drop'|'paste')=>number,report:(value:unknown)=>void){
 let busy=false,disposed=false;
 const inComposer=(event:Event)=>event.target instanceof Element&&!!event.target.closest('.mini-input');
 const receive=async(event:ClipboardEvent|DragEvent)=>{
  if(!event.isTrusted||!inComposer(event))return;
  if(event instanceof ClipboardEvent&&!(event.target instanceof HTMLTextAreaElement))return;
  const source=event instanceof ClipboardEvent?'paste':'drop';
  const data=event instanceof ClipboardEvent?event.clipboardData:event.dataTransfer;
  const files=Array.from(data?.files??[]);
  if(!files.length)return;
  event.preventDefault();
  if(busy)return;
  const slots=Math.max(0,Math.min(5,capacity(source)));
  if(!slots)return;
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
   event.dataTransfer.dropEffect=capacity('drop')>0?'copy':'none';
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
 invoke:(operation:string,payload?:unknown)=>ipcRenderer.invoke('pet:invoke',operation,payload),
 onFileTransfer,
 on:(name:string,callback:(value:unknown)=>void)=>{if(!allowed.has(name))throw Error('Unsupported event');const handler=(_:unknown,value:unknown)=>callback(value);ipcRenderer.on('pet:'+name,handler);return()=>ipcRenderer.removeListener('pet:'+name,handler);}
});
