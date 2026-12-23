import {request} from './bridge';
import {UUID} from './core';
export async function navigate(cid?:string){const r=await request<{observedAt:number}>('navigation.open',{cid});if(r.status!=='confirmed')throw Error('尚未確認導航目的地（'+r.code+'）');return r.value?.observedAt;}

export function windowsNoticeXml(cid:string,title:string,body:string){
 if(!UUID.test(cid))return;
 const xml=(value:string)=>value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu,'')
  .replace(/[&<>]/g,c=>c==='&'?'&amp;':c==='<'?'&lt;':'&gt;');
 return '<toast activationType="protocol" launch="agy-local://conversation/'+cid.toLowerCase()+'">'
  +'<visual><binding template="ToastGeneric"><text>'+xml(title)+'</text><text>'+xml(body)
  +'</text></binding></visual><audio silent="true"/></toast>';
}
