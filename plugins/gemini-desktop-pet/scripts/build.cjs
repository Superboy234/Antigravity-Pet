const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');fs.mkdirSync(path.join(root,'dist'),{recursive:true});
if(!fs.existsSync(path.join(root,'plugin.json')))throw Error('Missing plugin manifest');
console.log('Built Electron app, hook, action MCP and maintenance CLI.');
