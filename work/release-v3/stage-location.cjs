const fs=require('node:fs'),path=require('node:path');

const workspace=path.resolve(__dirname,'../..');
const formerWorkspace=path.join(require('node:os').homedir(),'Documents/Codex/2026-11-06/referenced-chatgpt-conversation-this-is-an');
const stagingRoot=path.join(__dirname,'stages');
const historyRoot=path.resolve(__dirname,'../../outputs/history/candidates/release-v3-stages');

function under(file,root){
 const relative=path.relative(root,file);
 return relative&&!relative.startsWith('..')&&!path.isAbsolute(relative)?relative:undefined;
}

// Frozen plans retain their original path in the package digest. Resolve the
// physical location separately and only within these two workspace roots.
function workspaceLocation(file){
 const absolute=path.resolve(file),relative=under(absolute,formerWorkspace);
 return relative?path.join(workspace,relative):absolute;
}

function stageLocation(file){
 const absolute=workspaceLocation(file);
 const original=under(absolute,stagingRoot);
 const archived=under(absolute,historyRoot);
 const relative=original??archived;
 if(!relative)return absolute;
 const name=relative.split(path.sep)[0];
 const live=fs.existsSync(path.join(stagingRoot,name));
 const saved=fs.existsSync(path.join(historyRoot,name));
 if(live&&saved)throw Error('stage-location-conflict:'+name);
 return original&&saved?path.join(historyRoot,relative):absolute;
}

module.exports={stageLocation,workspaceLocation,stagingRoot,historyRoot};
