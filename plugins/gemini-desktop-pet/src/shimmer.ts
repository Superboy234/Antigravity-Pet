const sweepMs=1260,restMs=1540,frameMs=1000/30;
const ease=(t:number)=>t*t*(3-2*t);

/** Sweeps the light over the titles of running tasks by moving one custom property. A CSS animation of the text's
 * background repaints the window at the display's full rate, also while the light is off the text, and took about
 * forty percent of a CPU core at 165 Hz. This paints thirty times a second during the sweep and not at all between. */
export function startShimmer(style:Pick<CSSStyleDeclaration,'setProperty'|'removeProperty'>,now=()=>performance.now()):()=>void{
  let timer:ReturnType<typeof setTimeout>|undefined;
  const sweep=()=>{
    const start=now();
    const step=()=>{
      const t=(now()-start)/sweepMs;
      if(t>=1){
        style.removeProperty('--shimmer-x');
        timer=setTimeout(sweep,restMs);
        return;
      }
      style.setProperty('--shimmer-x',(160-240*ease(t)).toFixed(1)+'%');
      timer=setTimeout(step,frameMs);
    };
    step();
  };
  sweep();
  return ()=>{clearTimeout(timer);style.removeProperty('--shimmer-x');};
}
