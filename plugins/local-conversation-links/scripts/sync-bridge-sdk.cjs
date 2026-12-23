const fs=require('node:fs'),path=require('node:path');
const bridge=path.resolve(__dirname,'../../antigravity-bridge'),source=path.join(bridge,'dist'),target=path.resolve(__dirname,'../link/bridge-sdk');
const names=['client','session','protocol','address'],files=names.flatMap(name=>['js','d.ts'].map(extension=>name+'.'+extension));
for(const file of files)if(!fs.existsSync(path.join(source,file)))throw Error('先建置 antigravity-bridge：缺少 '+file);
for(const name of names){const origin=path.join(bridge,'src',name+'.ts');if(fs.existsSync(origin)&&fs.statSync(origin).mtimeMs>fs.statSync(path.join(source,name+'.js')).mtimeMs)throw Error('先重新建置 antigravity-bridge：src/'+name+'.ts 比 dist 新');}
fs.mkdirSync(target,{recursive:true});for(const file of files)fs.copyFileSync(path.join(source,file),path.join(target,file));
console.log('Synchronized the generated bridge SDK (including recovery session).');
