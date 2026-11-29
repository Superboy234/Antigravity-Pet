// Isolated Windows hit-test fixture. Only its own window accepts clicks.
const {app,BrowserWindow}=require('electron');
const path=require('node:path');
const base=process.env.GEMINI_PET_TEST_UNDERLAY;
if(!base||!path.isAbsolute(base))throw Error('isolated fixture directory required');
app.setPath('userData',path.join(base,'underlay'));
let window;
app.whenReady().then(async()=>{
 window=new BrowserWindow({x:95,y:95,width:610,height:790,frame:false,resizable:false,
  backgroundColor:'#343057',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
 const html=`<!doctype html><meta charset="utf-8"><title>Gemini Pet QA Underlay</title>
 <style>html,body{margin:0;width:100%;height:100%;overflow:hidden}button{width:100%;height:100%;background:#343057;color:white;border:3px solid #ad9fde;text-align:left;font:18px system-ui;padding:18px;vertical-align:top}</style>
 <button aria-label="QA click receiver">QA receiver · 0</button><script>
 const button=document.querySelector('button');let count=0;
 button.addEventListener('click',()=>button.textContent='QA receiver · '+(++count));
 </script>`;
 await window.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
});
app.on('window-all-closed',()=>app.quit());
