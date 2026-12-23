import type {IdleActionOptions} from './renderer-lifecycle';

/** The idle action the overlay should ask for now, if any. `random` is in [0,1). */
export function idleAction({active,blocked,visible,character}:Pick<IdleActionOptions,'active'|'blocked'|'visible'|'character'>,random:number):string|undefined{
  if(active||blocked||!visible)return;
  const ids=['wave','stretch','look'].filter(id=>character.actions[id]);
  return ids[Math.floor(random*ids.length)];
}
