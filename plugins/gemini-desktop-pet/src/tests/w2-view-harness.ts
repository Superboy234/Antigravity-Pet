import assert from 'node:assert/strict';
import React from 'react';

// Runs one function component's hooks without a DOM; child elements are inspected, not rendered.
export function mount<P,R>(component:(props:P)=>R,initial:P){
  const internals=(React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots:any[]=[];
  let index=0,dirty=false,props=initial,output:R;
  const same=(a?:any[],b?:any[])=>!!a&&!!b&&a.length===b.length&&a.every((x,i)=>Object.is(x,b[i]));
  const effect=(run:()=>any,deps?:any[])=>{
    const slot=slots[index++]??={effect:true};
    if(!same(slot.deps,deps))slot.pending=run;
    slot.deps=deps;
  };
  const memo=(make:()=>any,deps:any[])=>{
    const slot=slots[index++]??={};
    if(!same(slot.deps,deps)){slot.value=make();slot.deps=deps;}
    return slot.value;
  };
  const hooks={
    useState:(value:any)=>{
      const slot=slots[index++]??={value:typeof value==='function'?value():value,set:(next:any)=>{
        const resolved=typeof next==='function'?next(slot.value):next;
        if(!Object.is(resolved,slot.value)){slot.value=resolved;dirty=true;}
      }};
      return [slot.value,slot.set];
    },
    useReducer:(reduce:any,initial:any)=>{
      const [value,set]=hooks.useState(initial);
      return [value,slots[index++]??=(action:any)=>set((state:any)=>reduce(state,action))];
    },
    useRef:(current:any)=>slots[index++]??={current},
    useMemo:memo,
    useCallback:(fn:any,deps:any[])=>memo(()=>fn,deps),
    useEffect:effect,useLayoutEffect:effect,
  };
  const pass=()=>{
    const previous=internals.H;
    internals.H=hooks;
    try{do{dirty=false;index=0;output=component(props);}while(dirty);}
    finally{internals.H=previous;}
    for(const slot of slots)if(slot.pending){
      const run=slot.pending;slot.pending=undefined;slot.cleanup?.();slot.cleanup=run();
    }
  };
  const flush=()=>{let n=0;do{assert.ok(n++<50,'render loop');pass();}while(dirty);return output!;};
  flush();
  return {
    render:(next:P)=>{props=next;return flush();},
    flush,
    unmount:()=>{for(const slot of slots)slot.cleanup?.();},
  };
}

export function walk(node:any,out:any[]=[]):any[]{
  if(Array.isArray(node))for(const child of node)walk(child,out);
  else if(node&&typeof node==='object'&&node.props){out.push(node);walk(node.props.children,out);walk(node.props.replyForm,out);}
  return out;
}
