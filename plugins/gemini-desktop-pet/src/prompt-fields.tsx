import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {ContextItem} from './bridge';

export function PromptFields({item,onCancel,onAttached,onDirtyChange}:{
 item:ContextItem;onCancel:()=>void;onAttached:(item:ContextItem)=>void;onDirtyChange?:(dirty:boolean)=>void;
}){
 const fields=item.promptArguments??[];
 const [values,setValues]=useState<string[]>(()=>fields.map(()=>''));
 const [saving,setSaving]=useState(false),[error,setError]=useState(false);
 const pending=useRef(false),active=useRef(true);
 const missingRequired=fields.some((field,i)=>field.required&&!values[i].trim());
 const dirty=values.some(value=>value!=='');
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 useLayoutEffect(()=>{onDirtyChange?.(dirty);},[dirty]);
 useLayoutEffect(()=>()=>onDirtyChange?.(false),[]);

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
 return <form className="prompt-fields" onSubmit={e=>{e.preventDefault();void attach();}}
  onKeyDown={e=>{
   if(e.nativeEvent.isComposing||e.keyCode===229)return;
   if(e.key==='Escape'){e.preventDefault();onCancel();}
   else if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!saving&&!missingRequired){e.preventDefault();void attach();}
  }}>
  <div className="candidate-heading"><span>{item.label}</span><button type="button" className="mini-close" aria-label="關閉參數" title="關閉參數 (Esc)" onClick={onCancel}>×</button></div>
  {fields.map((field,index)=><label key={field.name}>
   <span>{field.name}{field.required?'（必填）':''}</span>
   {field.description&&<small>{field.description}</small>}
   <textarea className="candidate-query" rows={2} autoFocus={index===0} required={field.required} maxLength={4096}
    autoComplete="off" value={values[index]} onChange={e=>{
     const value=e.currentTarget.value;
     setValues(old=>old.map((current,i)=>i===index?value:current));
    }}/>
  </label>)}
  {error&&<div role="status" className="send-status">無法加入 MCP 提示</div>}
  <button type="submit" className="primary" disabled={saving||missingRequired}>{saving?'加入中…':'加入提示'}</button>
 </form>;
}
