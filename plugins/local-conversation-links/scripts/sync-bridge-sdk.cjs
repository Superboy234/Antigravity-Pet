const fs=require('node:fs'),path=require('node:path');
const source=path.resolve(__dirname,'../../antigravity-bridge/dist'),target=path.resolve(__dirname,'../link/bridge-sdk');fs.mkdirSync(target,{recursive:true});
for(const name of ['client','session','protocol','address'])for(const extension of ['js','d.ts'])fs.copyFileSync(path.join(source,name+'.'+extension),path.join(target,name+'.'+extension));
console.log('Synchronized the generated bridge SDK (including recovery session).');
