export interface VisibleWindows<T>{main:boolean;panel?:T;mini?:T;focusedMini?:T;}
/** Capture and desktop locking may overlap. Restore the original visible
 * windows only after the last reason ends; callers validate live references. */
export class VisibilityGate<T>{
 private reasons=new Set<string>();private saved?:VisibleWindows<T>;
 get active(){return this.reasons.size>0;}
 suppress(reason:'capture'|'lock',visible:VisibleWindows<T>){
  if(!this.active)this.saved={...visible};
  if(reason==='lock'&&this.saved)delete this.saved.focusedMini;
  this.reasons.add(reason);
 }
 resume(reason:'capture'|'lock'):VisibleWindows<T>|undefined{if(!this.reasons.delete(reason)||this.active)return;const saved=this.saved;this.saved=undefined;return saved;}
 deferMain(){
  if(!this.saved)return false;
  this.saved.main=true;
  return true;
 }
 /** An explicit open requested while hidden is shown after suppression ends. */
 defer(kind:'panel'|'mini',window:T){
  if(!this.active)return false;
  this.saved??={main:false};
  if(kind==='mini'&&this.saved.focusedMini!==window)delete this.saved.focusedMini;
  this.saved[kind]=window;
  return true;
 }
}
