/** The idle action the overlay should ask for now, if any. `random` is in [0,1). */
export function idleAction(data:any,hidden:boolean,random:number):string|undefined{
  if(hidden||data.activeCount||data.actionBlocked||!data.state.settings.visible)return;
  const ids=['wave','stretch','look'].filter(id=>data.character.actions[id]);
  return ids[Math.floor(random*ids.length)];
}
/** What restarts the idle countdown when it changes: plain values only, because
 * every state broadcast delivers fresh copies of all objects. */
export function idleTimerKey(data:any):unknown[]{
  const s=data.state.settings;
  return [s.idleFrequency,data.activeCount??0,s.idleActions,s.reducedMotion,s.visible];
}
