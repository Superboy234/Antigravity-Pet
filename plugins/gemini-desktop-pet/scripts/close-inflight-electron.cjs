// Runs only inside the isolated --close-inflight interaction harness.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {app,BrowserWindow}=require('electron');
const {scaled}=require('../../../tools/qa/qa-time.cjs');
const data=process.env.GEMINI_PET_DATA;
assert.ok(process.env.GEMINI_PET_TEST&&data&&path.basename(path.dirname(data)).startsWith('pet-v3-close-inflight-'));
const base=path.dirname(data);
require('../dist/main.js');

function read(name){
 try{return JSON.parse(fs.readFileSync(path.join(base,name),'utf8'));}catch{return null;}
}
async function until(probe,message){
 const end=Date.now()+scaled(10000);
 while(Date.now()<end){
  const value=await probe();
  if(value)return value;
  await delay(40);
 }
 throw Error(message);
}
const evaluate=(win,code)=>win.webContents.executeJavaScript(code);
const mini=()=>BrowserWindow.getAllWindows().find(win=>new URL(win.webContents.getURL()||'about:blank').searchParams.get('view')==='mini');
const status=win=>evaluate(win,`(() => {
 const field=document.querySelector('textarea'),send=document.querySelector('[aria-label="傳送訊息"]');
 if(!field||!send)return null;
 return {length:field.value.length,disabled:send.disabled,message:document.querySelector('[role="status"]')?.textContent??''};
})()`).catch(()=>null);
const input=(win,text)=>evaluate(win,`(() => {
 const field=document.querySelector('textarea');
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,${JSON.stringify(text)});
 field.dispatchEvent(new Event('input',{bubbles:true}));
})()`);
const click=(win,selector)=>evaluate(win,`document.querySelector(${JSON.stringify(selector)}).click()`);
const close=win=>evaluate(win,`setTimeout(()=>void window.pet.invoke('mini-close',{force:true}),0);true`);

async function main(){
 const overlay=await until(()=>{
  const win=BrowserWindow.getAllWindows().find(item=>{const url=new URL(item.webContents.getURL()||'about:blank');return url.pathname.endsWith('/ui/index.html')&&!url.searchParams.has('view');});
  if(win&&!win.webContents.isLoading())return win;
 },'pet overlay did not start');
 await until(()=>evaluate(overlay,`window.pet.invoke('snapshot').then(s=>s.capabilities.createWithoutProject)`).catch(()=>false),'fixture Bridge did not connect');
 async function open(){
  await evaluate(overlay,`window.pet.invoke('new')`);
  return until(async()=>{const win=mini();if(win&&await status(win))return win;},'mini window did not render');
 }
 const old=await open();
 await input(old,'fixture old pending draft');
 await until(async()=>(await status(old))?.disabled===false,'initial send not enabled');
 await click(old,'[aria-label="傳送訊息"]');
 const started=await until(()=>{const r=read('harness-report.json');if(r?.attempts[0]?.status==='pending'&&r.sends.length===1)return r;},'first send did not reach fixture');
 // The interface only warns while a send is in flight. A forced close, as from the system, must still be safe.
 assert.deepEqual(await evaluate(old,`window.pet.invoke('mini-close')`),{ok:false,inFlight:true});
 assert.equal(old.isDestroyed(),false);
 await close(old);
 await until(()=>old.isDestroyed(),'old mini did not close');

 const reopened=await open();
 const blank=await status(reopened);
 assert.equal(blank.length,0);
 const draft='fixture second window draft';
 await input(reopened,draft);
 await until(async()=>{
  const value=await status(reopened);
  return value?.length===draft.length&&value.disabled&&value.message==='上一筆傳送仍在處理';
 },'new window did not block while the old send was pending');
 await click(reopened,'[aria-label="傳送訊息"]');
 assert.equal(read('harness-report.json').attempts.length,1);
 fs.writeFileSync(path.join(base,'release-first-send'),'continue');
 await until(()=>read('harness-report.json')?.attempts[0]?.status==='confirmed','old send did not finish after close');
 const released=await until(async()=>{
  const value=await status(reopened);
  if(value?.length===draft.length&&!value.disabled)return value;
 },'old response disturbed the new draft');
 const independent=await evaluate(reopened,`window.pet.invoke('snapshot').then(s=>({cid:s.miniTarget??null,unknown:s.miniUnknown}))`);
 assert.deepEqual(independent,{cid:null,unknown:false});
 assert.equal(read('harness-report.json').attempts.length,1);
 assert.equal(released.message,'上一筆已由 Antigravity 接受');
 assert.equal(await evaluate(reopened,`window.pet.invoke('snapshot').then(s=>s.receipt?.cid)`),started.sends[0].cid);

 await close(reopened);
 await until(()=>reopened.isDestroyed(),'second window did not close');
 const next=await open();
 assert.equal((await status(next)).length,0);
 assert.equal(await evaluate(next,`window.pet.invoke('snapshot').then(s=>s.miniTarget??null)`),null);
 assert.ok(!fs.readFileSync(path.join(data,'state.json'),'utf8').includes(draft));

 const snapshot=()=>evaluate(next,`window.pet.invoke('snapshot').then(s=>({cid:s.miniTarget??null,unknown:s.miniUnknown}))`);
 await input(next,'fixture explicit second send');
 await until(async()=>(await status(next))?.disabled===false,'new send not enabled');
 await click(next,'[aria-label="傳送訊息"]');
 await until(()=>evaluate(next,`window.pet.invoke('snapshot').then(s=>!s.miniBusy && s.receipt?.status==='unknown')`),
  'lost create acknowledgement did not hold the draft');
 await evaluate(next,`window.pet.invoke('snapshot').then(s=>window.pet.invoke('check-receipt',{id:s.receipt.operationId}))`);
 const target=(await snapshot()).cid;
 assert.equal(target,read('harness-report.json').sends[1].cid,'recovered create did not bind the originating window');
 assert.notEqual(target,started.sends[0].cid);
 await until(async()=>(await status(next))?.length===0,'confirmed send did not clear text');
 const follow='fixture follow-up with wrong receipt';
 await input(next,follow);
 await until(async()=>(await status(next))?.disabled===false,'follow-up not enabled');
 await click(next,'[aria-label="傳送訊息"]');
 await until(async()=>{
  const state=await snapshot();
  return state.cid===target&&state.unknown;
 },'mismatched follow-up receipt was not treated as unknown');
 let lastStatus;
 const kept=await until(async()=>{
  const value=await status(next);
  lastStatus=value;
  if(value?.length===follow.length&&value.disabled&&value.message.includes('結果未確認'))return value;
 },'mismatched receipt did not preserve the follow-up').catch(async error=>{
   console.error({lastStatus,expectedLength:follow.length,receipt:await evaluate(next,
    "window.pet.invoke('snapshot').then(s=>[s.miniBusy,s.miniUnknown,s.receipt?.status,s.receipt?.code])")});
   throw error;
 });
 assert.ok(kept);
 const calls=read('harness-report.json');
 assert.deepEqual(calls.attempts.map(item=>item.op),['chat.create','chat.create','chat.send']);
 assert.deepEqual(calls.sends.map(item=>item.cid),[started.sends[0].cid,target,target]);
 const report={
  at:new Date().toISOString(),scope:'Real isolated Electron renderer and authenticated Bridge IPC, synthetic App RPCs.',
  inFlightAtClose:true,reopenedBlank:true,blockedWhilePreviousPending:true,oldSendConfirmed:true,
  oldCid:started.sends[0].cid,previousReceiptCidVisible:true,newTargetAfterOldReply:null,newDraftRetained:true,thirdWindowBlank:true,
  attemptsBeforeExplicitNewSend:1,explicitNewCid:target,mismatchedFollowupHeldAsUnknown:true,attempts:3,
 };
 fs.writeFileSync(path.join(base,'close-inflight-report.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
 app.quit();
}
app.whenReady().then(main).catch(error=>{console.error(error.message);app.exit(2);});
