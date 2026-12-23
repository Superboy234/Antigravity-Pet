import {useCallback,useState} from 'react';

/** Stable callbacks: views put onError in effect deps that own observers and forced layout. */
export function useErrorBanner(){
  const [error,setError]=useState('');
  const onError=useCallback((e:any)=>setError(e?.message??'操作失敗'),[]);
  const clear=useCallback(()=>setError(''),[]);
  return {error,onError,clear};
}

/** The card window reports every show/hide; before its first event only the setting is known. */
export function animationsHidden(windowVisible:boolean|undefined,petVisible:boolean|undefined){
  return !(windowVisible??petVisible!==false);
}

export interface IdleActionOptions {
  enabled:boolean;
  seconds?:number;
  active:number;
  visible:boolean;
  character:{id:string;actions:Record<string,unknown>};
}

/** Every pet:state is a fresh clone, so the interval restarts on values, never on object identity. */
export class IdleActionTimer {
  private timer?:ReturnType<typeof setInterval>;
  private key?:string;
  private latest?:IdleActionOptions;
  constructor(private play:(id:string)=>void,private blocked:()=>boolean){}

  update(options:IdleActionOptions){
    this.latest=options;
    const {enabled,active,visible,character}=options;
    const seconds=Math.max(15,options.seconds??45);
    const key=JSON.stringify([enabled,seconds,active,visible,character.id]);
    if(key===this.key)return;
    this.stop();
    this.key=key;
    if(enabled)this.timer=setInterval(()=>this.tick(),seconds*1000);
  }

  stop(){
    clearInterval(this.timer);
    this.timer=undefined;
    this.key=undefined;
  }

  private tick(){
    const {active,visible,character}=this.latest!;
    if(active||!visible||this.blocked())return;
    const ids=['wave','stretch','look'].filter(id=>character.actions[id]);
    if(ids.length)this.play(ids[Math.floor(Math.random()*ids.length)]);
  }
}
