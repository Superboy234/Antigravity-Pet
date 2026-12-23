export const atlasRetryDelays=[1000,3000,10000];
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
/** One retrying load per atlas, shared by the canvas and the hit mask so both recover together. */
export class AtlasStore<T>{
 private ready=new Map<number,T>();private pending=new Map<number,Promise<T>>();private failures=new Set<number>();private disposed=false;
 constructor(private fetchAtlas:(index:number,attempt:number)=>Promise<T>,private delays:number[]=atlasRetryDelays,private wait=pause){}
 image(index:number){return this.ready.get(index);}
 failed(index:number){return this.failures.has(index);}
 forgetFailures(){this.failures.clear();}
 dispose(){this.disposed=true;}
 load(index:number):Promise<T>{
  const held=this.ready.get(index);if(held!==undefined)return Promise.resolve(held);
  const active=this.pending.get(index);if(active)return active;
  this.failures.delete(index);
  const loading=this.attempt(index).then(image=>{this.ready.set(index,image);this.pending.delete(index);return image;},error=>{this.failures.add(index);this.pending.delete(index);throw error;});
  this.pending.set(index,loading);
  void loading.catch(()=>{});
  return loading;
 }
 private async attempt(index:number){
  for(let attempt=0;;attempt++){
   try{return await this.fetchAtlas(index,attempt);}
   catch(error){
    if(this.disposed||attempt>=this.delays.length)throw error;
    await this.wait(this.delays[attempt]);
    if(this.disposed)throw error;
   }
  }
 }
}
