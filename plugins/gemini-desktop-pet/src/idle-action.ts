/** The idle action the overlay should ask for now, if any. `random` is in [0,1). */
export function idleAction(data:any,hidden:boolean,random:number):string|undefined{
  if(hidden||data.activeCount||data.actionBlocked||!data.state.settings.visible)return;
  const ids=['wave','stretch','look'].filter(id=>data.character.actions[id]);
  return ids[Math.floor(random*ids.length)];
}
