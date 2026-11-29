import React,{useEffect,useRef,useState} from 'react';
import type {ContextItem} from './bridge';

export function PromptFields({item,onCancel,onAttached}:{
 item:ContextItem;onCancel:()=>void;onAttached:(item:ContextItem)=>void;
}){
 const fields=item.promptArguments??[];
 const [values,setValues]=useState<string[]>(()=>fields.map(()=>''));
 const [saving,setSaving]=useState(false),[error,setError]=useState(false);
 const pending=useRef(false),active=useRef(true);
 const missingRequired=fields.some((field,i)=>field.required&&!values[i].trim());
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);

 const attach=async()=>{
  if(pending.current||missingRequired)return;
  pending.current=true;setSaving(true);setError(false);
  try{
   const attached=await window.pet.invoke('configure-prompt',{
    id:item.id,values:Object.fromEntries(fields.map((field,i)=>[field.name,values[i]])),
   });
   if(active.current)onAttached(attached);
  }catch{
   if(active.current)setError(true);
  }finally{
   pending.current=false;
   if(active.current)setSaving(false);
  }
 };
 return <form className="prompt-fields" onSubmit={e=>e.preventDefault()}
  onKeyDown={e=>{
   if(e.nativeEvent.isComposing||e.keyCode===229)return;
   if(e.key==='Escape'){e.preventDefault();onCancel();}
  }}>
  <div className="candidate-heading"><span>{item.label}</span><button type="button" aria-label="關閉參數" onClick={onCancel}>×</button></div>
  {fields.map((field,index)=><label key={field.name}>
   <span>{field.name}{field.required?'（必填）':''}</span>
   {field.description&&<small>{field.description}</small>}
   <textarea className="candidate-query" rows={2} autoFocus={index===0} required={field.required} maxLength={4096}
    autoComplete="off" value={values[index]} onChange={e=>{
     const value=e.currentTarget.value;
     setValues(old=>old.map((current,i)=>i===index?value:current));
    }}/>
  </label>)}
  {error&&<div role="status">無法加入 MCP 提示</div>}
  <button type="button" className="primary" disabled={saving||missingRequired} onClick={()=>void attach()}>加入提示</button>
 </form>;
}
