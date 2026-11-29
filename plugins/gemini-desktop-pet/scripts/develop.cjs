const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),data=path.join(root,'.dev-data');
const exe=process.env.GEMINI_PET_ELECTRON||path.join(root,'node_modules/electron/dist/electron.exe');
if(!fs.existsSync(exe))throw Error('請將 GEMINI_PET_ELECTRON 指向既有 Electron 執行檔');
const child=spawn(exe,[path.join(root,'dist/main.js')],{cwd:root,stdio:'inherit',windowsHide:false,env:{...process.env,GEMINI_PET_TEST:'1',GEMINI_PET_DATA:data}});
child.on('error',()=>{process.exitCode=1;});child.on('exit',code=>process.exit(code??1));
process.on('SIGINT',()=>child.kill());process.on('SIGTERM',()=>child.kill());
