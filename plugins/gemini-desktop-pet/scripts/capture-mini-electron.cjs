// Isolated regression with real Electron focus and the product capture inbox.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {app,BrowserWindow}=require('electron');
const data=process.env.GEMINI_PET_DATA;
assert.ok(process.env.GEMINI_PET_TEST&&data&&path.basename(path.dirname(data)).startsWith('pet-v3-capture-mini-'));
const base=path.dirname(data);
const physical=process.env.GEMINI_PET_QA_CAPTURE_CLICK==='1';
require('../dist/main.js');

async function until(probe,message,timeout=6000){
 const end=Date.now()+timeout;
 while(Date.now()<end){
  const result=await probe();if(result)return result;
  await delay(45);
 }
 throw Error(message);
}
function post(event){
 const dir=path.join(data,'inbox'),file=path.join(dir,randomUUID()+'.json');
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(file+'.tmp',JSON.stringify(event));fs.renameSync(file+'.tmp',file);
}
function read(file){
 try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}
}
const view=(win,code)=>win.webContents.executeJavaScript(code);
const isMini=win=>win.webContents.getURL().includes('?view=mini');
const fieldLength=win=>view(win,`document.querySelector('textarea')?.value.length ?? -1`).catch(()=>-1);

async function main(){
 const overlay=await until(()=>BrowserWindow.getAllWindows().find(win=>new URL(win.webContents.getURL()||'about:blank').pathname.endsWith('/ui/index.html')&&!win.webContents.getURL().includes('view=')&&!win.webContents.isLoading()),'overlay not ready');
 const outside=new BrowserWindow({title:'Gemini QA · 外部視窗',width:260,height:110,x:40,y:40,show:false,alwaysOnTop:true});
 await outside.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<title>Gemini QA · 外部視窗</title><button>測試外部點擊</button><script>window.qaClicks=0;document.querySelector("button").addEventListener("click",()=>window.qaClicks++)</script>'));
 outside.showInactive();
 async function open(){
  await view(overlay,`window.pet.invoke('new')`);
  const mini=await until(async()=>{
   const win=BrowserWindow.getAllWindows().find(isMini);
   if(win?.isVisible()&&await fieldLength(win)>=0)return win;
  },'mini did not open');
  mini.focus();await until(()=>mini.isFocused(),'mini did not gain initial focus');
  return mini;
 }
 async function capture(mini){
  assert.equal(mini.isFocused(),true);
  const id=randomUUID();
  post({event:'capture',seconds:1,id});
  await until(()=>read(path.join(data,'capture-ack.json'))?.id===id&&!mini.isVisible()&&!overlay.isVisible(),'capture did not hide both windows');
  outside.focus();
  await until(()=>outside.isFocused(),'outside window did not receive focus while the mini was hidden');
  await until(()=>!mini.isDestroyed()&&mini.isVisible()&&overlay.isVisible(),'capture did not restore both windows');
  await delay(170);
  assert.ok(!mini.isDestroyed()&&mini.isVisible(),'restored mini closed before the outside action');
  return mini.isFocused();
 }
 async function leave(phase){
  if(physical){
   const previous=await view(outside,'window.qaClicks');
   fs.writeFileSync(path.join(base,'capture-mini-click-ready.json'),JSON.stringify({phase}));
   console.log(JSON.stringify({outsideClickReady:phase}));
   await until(async()=>await view(outside,'window.qaClicks')>previous,'physical outside click not observed',60000);
  }else outside.focus();
  await until(()=>outside.isFocused(),'external window did not gain focus');
  await delay(250);
 }
 const empty=await open();
 assert.equal(await fieldLength(empty),0);
 const emptyRestoredFocus=await capture(empty);
 await leave('empty');
 const emptyClosedOnOutside=empty.isDestroyed();
 if(!emptyClosedOnOutside)empty.close();

 const draft=await open(),text='fixture kept across capture';
 await view(draft,`(() => {
  const field=document.querySelector('textarea');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,${JSON.stringify(text)});
  field.dispatchEvent(new Event('input',{bubbles:true}));
 })()`);
 await until(async()=>await fieldLength(draft)===text.length,'fixture text missing');
 const draftRestoredFocus=await capture(draft);
 await leave('draft');
 const draftRetained=!draft.isDestroyed()&&await fieldLength(draft)===text.length;
 const result={at:new Date().toISOString(),scope:'Real Electron windows and product capture IPC. Outside focus moved to a second isolated window.',
  emptyRestoredFocus,emptyClosedOnOutside,draftRestoredFocus,draftRetained,physicalOutsideClick:physical};
 fs.writeFileSync(path.join(base,'capture-mini-report.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
 if(!emptyRestoredFocus||!emptyClosedOnOutside||!draftRestoredFocus||!draftRetained){
  console.error('capture mini focus regression');process.exitCode=2;
 }
 app.quit();
}
app.whenReady().then(main).catch(error=>{console.error(error.message);app.exit(2);});
