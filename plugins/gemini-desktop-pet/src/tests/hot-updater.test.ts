import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {
 DEFAULT_SOURCE_DIR,
 REQUIRED_SOURCE_FILES,
 checkUpdate,
 computeBuildHash,
 countPendingReceipts,
 hasRollbackBackup,
 isManagedRelativePath,
 isProtectedPath,
 readUpdaterPrefs,
 rollbackFromBackup,
 syncFromSource,
 writeUpdaterPrefs,
} from '../hot-updater';
import {createTestDirectory} from './scratch';

function writeTree(root:string,files:Record<string,string>){
 for(const [rel,content] of Object.entries(files)){
  const abs=path.join(root,rel);
  fs.mkdirSync(path.dirname(abs),{recursive:true});
  fs.writeFileSync(abs,content,'utf8');
 }
}

function makeBasePluginFiles(tag:string):Record<string,string>{
 return {
  'plugin.json':JSON.stringify({id:'gemini-desktop-pet',version:'0.3.25',tag}),
  'package.json':JSON.stringify({name:'gemini-desktop-pet',version:'0.3.25'}),
  'dist/main.js':`// main ${tag}`,
  'dist/host.js':`// host ${tag}`,
  'dist/renderer.js':`// renderer ${tag}`,
  'dist/preload.js':`// preload ${tag}`,
  'ui/style.css':`/* style ${tag} */`,
  'ui/antigravity-settings-pane.js':`// pane ${tag}`,
  'src/sample.ts':`export const tag=${JSON.stringify(tag)};`,
  'pet/bridge-sdk/client.js':`// client ${tag}`,
  'pet/bridge-sdk/session.js':'// session',
  'pet/bridge-sdk/protocol.js':'// protocol',
  'pet/bridge-sdk/address.js':'// address',
  'pet/bridge-sdk/companion-contract.js':'// contract',
  'assets/character.json':'{}',
 };
}

test('computeBuildHash is deterministic and ignores protected directories/files',()=>{
 const dir=createTestDirectory();
 writeTree(dir,{
  ...makeBasePluginFiles('v1'),
  'sidecars/companion/sidecar.json':'{"node":"installed-node"}',
  'mcp_config.json':'{"mcp":"installed-mcp"}',
  'node_modules/pkg/index.js':'module.exports=1;',
  'data/state.json':'{"schemaVersion":3}',
 });
 const h1=computeBuildHash(dir);
 assert.match(h1,/^[0-9a-f]{12}$/);
 // Modifying protected files must not affect buildHash.
 writeTree(dir,{
  'sidecars/companion/sidecar.json':'{"node":"changed-node"}',
  'mcp_config.json':'{"mcp":"changed-mcp"}',
  'node_modules/pkg/index.js':'module.exports=2;',
  'data/state.json':'{"schemaVersion":3,"x":1}',
 });
 assert.equal(computeBuildHash(dir),h1);
 // Modifying a managed file changes buildHash.
 writeTree(dir,{'ui/style.css':'/* updated */'});
 assert.notEqual(computeBuildHash(dir),h1);

 assert.equal(isProtectedPath('sidecars/companion/sidecar.json'),true);
 assert.equal(isProtectedPath('mcp_config.json'),true);
 assert.equal(isProtectedPath('../escape.js'),true);
 assert.equal(isProtectedPath('node_modules/x.js'),true);
 assert.equal(isProtectedPath('data/state.json'),true);
 assert.equal(isManagedRelativePath('sidecars/companion/sidecar.json'),false);
 assert.equal(isManagedRelativePath('mcp_config.json'),false);
 assert.equal(isManagedRelativePath('dist/main.js'),true);
 assert.equal(isManagedRelativePath('ui/antigravity-settings-pane.js'),true);
 assert.equal(isManagedRelativePath('plugin.json'),true);
 assert.equal(isManagedRelativePath('assets/app-avatar.png'),true);
 assert.equal(isManagedRelativePath('assets/app-avatar-64.png'),true);
 assert.equal(isManagedRelativePath('assets/app-icon.ico'),true);
 assert.equal(isManagedRelativePath('platform/win/dcomp-underlay.cs'),true);
 assert.equal(isManagedRelativePath('platform/win/dcomp-underlay.exe'),true);
 assert.equal(isManagedRelativePath('assets/preview.png'),true);
 assert.equal(isManagedRelativePath('pet/bridge-sdk/client.js'),true);
 assert.equal(isManagedRelativePath('assets/gemini-v3-clean/idle-atlas.png'),true);
 assert.equal(isManagedRelativePath('assets/gemini-v3-clean/idle-contact.jpg'),false);
 assert.equal(isManagedRelativePath('assets/gemini-v3-clean/source/idle-atlas.png'),false);
 assert.equal(isManagedRelativePath('pet/__pycache__/core.pyc'),false);
});

test('checkUpdate validates required built files and reports exact changedFiles',()=>{
 const installed=createTestDirectory();
 const source=createTestDirectory();
 writeTree(installed,makeBasePluginFiles('v1'));
 // Missing required files should fail.
 writeTree(source,{'plugin.json':'{"version":"0.3.25"}'});
 const bad=checkUpdate(installed,source);
 assert.equal(bad.ok,false);
 assert.ok(bad.error&&bad.error.includes('dist/main.js'));
 assert.ok(REQUIRED_SOURCE_FILES.every(file=>bad.error!.includes(file)||file==='plugin.json'));

 // Identical source reports no changes.
 writeTree(source,makeBasePluginFiles('v1'));
 const same=checkUpdate(installed,source);
 assert.equal(same.ok,true);
 assert.equal(same.hasChanges,false);
 assert.deepEqual(same.changedFiles,[]);
 assert.equal(same.installedHash,same.sourceHash);

 // Differing files are reported sorted.
 writeTree(source,{'ui/style.css':'/* v2 */','dist/new-mod.js':'// added'});
 const diff=checkUpdate(installed,source);
 assert.equal(diff.ok,true);
 assert.equal(diff.hasChanges,true);
 assert.deepEqual(diff.changedFiles,['dist/new-mod.js','ui/style.css']);
});

test('syncFromSource and rollbackFromBackup strictly preserve sidecar.json and mcp_config.json',()=>{
 const installed=createTestDirectory();
 const source=createTestDirectory();
 const dataDir=createTestDirectory();
 const installedSidecar='{"command":"C:\\\\installed\\\\node.exe","protected":true}';
 const installedMcp='{"server":"installed-only"}';
 writeTree(installed,{
  ...makeBasePluginFiles('v1'),
  'assets/app-avatar.png':'avatar-v1',
  'assets/app-avatar-64.png':'avatar64-v1',
  'assets/app-icon.ico':'ico-v1',
  'platform/win/dcomp-underlay.cs':'// cs v1',
  'platform/win/dcomp-underlay.exe':'exe-v1',
  'dist/obsolete.js':'// old file to prune',
  'sidecars/companion/sidecar.json':installedSidecar,
  'mcp_config.json':installedMcp,
 });
 writeTree(source,{
  ...makeBasePluginFiles('v2'),
  'assets/app-avatar.png':'avatar-v2',
  'assets/app-avatar-64.png':'avatar64-v2',
  'assets/app-icon.ico':'ico-v2',
  'platform/win/dcomp-underlay.cs':'// cs v2',
  'platform/win/dcomp-underlay.exe':'exe-v2',
  'dist/added.js':'// brand new',
  // Even if source contains different sidecar/mcp templates, they must NEVER overwrite installed!
  'sidecars/companion/sidecar.json':'{"command":"WRONG-TEMPLATE"}',
  'mcp_config.json':'{"server":"WRONG-TEMPLATE"}',
 });
 const v1Hash=computeBuildHash(installed);
 assert.equal(hasRollbackBackup(dataDir),false);

 // Self-sync must be rejected.
 const selfSync=syncFromSource(installed,installed,dataDir);
 assert.equal(selfSync.ok,false);

 // Sync v1 -> v2.
 const synced=syncFromSource(installed,source,dataDir);
 assert.equal(synced.ok,true);
 assert.equal(synced.previousHash,v1Hash);
 assert.equal(synced.newHash,computeBuildHash(source));
 assert.equal(hasRollbackBackup(dataDir),true);
 assert.equal(checkUpdate(installed,source).hasChanges,false);
 assert.equal(fs.existsSync(path.join(installed,'dist/added.js')),true);
 assert.equal(fs.existsSync(path.join(installed,'dist/obsolete.js')),false);
 assert.equal(fs.readFileSync(path.join(installed,'assets/app-icon.ico'),'utf8'),'ico-v2');
 assert.equal(fs.readFileSync(path.join(installed,'platform/win/dcomp-underlay.exe'),'utf8'),'exe-v2');
 // Protected files remained 100% untouched.
 assert.equal(fs.readFileSync(path.join(installed,'sidecars/companion/sidecar.json'),'utf8'),installedSidecar);
 assert.equal(fs.readFileSync(path.join(installed,'mcp_config.json'),'utf8'),installedMcp);

 // Rollback v2 -> v1.
 const rb=rollbackFromBackup(installed,dataDir);
 assert.equal(rb.ok,true);
 assert.equal(rb.restoredHash,v1Hash);
 assert.equal(computeBuildHash(installed),v1Hash);
 assert.equal(fs.existsSync(path.join(installed,'dist/added.js')),false);
 assert.equal(fs.existsSync(path.join(installed,'dist/obsolete.js')),true);
 assert.equal(fs.readFileSync(path.join(installed,'assets/app-icon.ico'),'utf8'),'ico-v1');
 assert.equal(fs.readFileSync(path.join(installed,'platform/win/dcomp-underlay.exe'),'utf8'),'exe-v1');
 assert.equal(fs.readFileSync(path.join(installed,'sidecars/companion/sidecar.json'),'utf8'),installedSidecar);
 assert.equal(fs.readFileSync(path.join(installed,'mcp_config.json'),'utf8'),installedMcp);
});

test('syncFromSource with nothing to change keeps the existing rollback backup',()=>{
 const installed=createTestDirectory();
 const source=createTestDirectory();
 const dataDir=createTestDirectory();
 const freshData=createTestDirectory();
 writeTree(installed,makeBasePluginFiles('v1'));
 writeTree(source,makeBasePluginFiles('v2'));
 const v1Hash=computeBuildHash(installed);
 const v2Hash=computeBuildHash(source);
 assert.notEqual(v1Hash,v2Hash);
 assert.equal(syncFromSource(installed,source,dataDir).ok,true);
 const manifestPath=path.join(dataDir,'hot-backups','prev','manifest.json');
 assert.equal(JSON.parse(fs.readFileSync(manifestPath,'utf8')).buildHash,v1Hash);

 // Pressing "hot update" again with an unchanged source must not replace the only backup.
 const again=syncFromSource(installed,source,dataDir);
 assert.equal(again.ok,true);
 assert.deepEqual(again.changedFiles,[]);
 assert.equal(again.previousHash,v2Hash);
 assert.equal(again.newHash,v2Hash);
 assert.equal(JSON.parse(fs.readFileSync(manifestPath,'utf8')).buildHash,v1Hash,'the v1 backup was replaced by a copy of the installed v2');
 const rb=rollbackFromBackup(installed,dataDir);
 assert.equal(rb.ok,true);
 assert.equal(rb.restoredHash,v1Hash);
 assert.equal(computeBuildHash(installed),v1Hash);

 // A no-op sync has nothing to roll back to, so it must not invent a backup either.
 writeTree(installed,makeBasePluginFiles('v2'));
 assert.equal(syncFromSource(installed,source,freshData).ok,true);
 assert.equal(hasRollbackBackup(freshData),false);
});

function isCaseInsensitiveDirectory(dir:string):boolean{
 const probe=path.join(dir,'CaseProbe.txt');
 fs.writeFileSync(probe,'');
 const insensitive=fs.existsSync(path.join(dir,'caseprobe.txt'));
 fs.unlinkSync(probe);
 return insensitive;
}

test('syncFromSource keeps a managed file whose name only changed case',t=>{
 const installed=createTestDirectory();
 if(!isCaseInsensitiveDirectory(installed)){t.skip('needs a case-insensitive file system');return;}
 const source=createTestDirectory();
 const dataDir=createTestDirectory();
 writeTree(installed,{...makeBasePluginFiles('v1'),'ui/Panel.css':'/* panel v1 */'});
 writeTree(source,{...makeBasePluginFiles('v2'),'ui/panel.css':'/* panel v2 */'});

 const synced=syncFromSource(installed,source,dataDir);
 assert.equal(synced.ok,true);
 assert.equal(fs.existsSync(path.join(installed,'ui/panel.css')),true,'the renamed file was deleted right after it was copied');
 assert.equal(fs.readFileSync(path.join(installed,'ui/panel.css'),'utf8'),'/* panel v2 */');
 assert.deepEqual(fs.readdirSync(path.join(installed,'ui')).sort(),['antigravity-settings-pane.js','panel.css','style.css']);
 assert.equal(synced.newHash,computeBuildHash(source));
 assert.equal(checkUpdate(installed,source).hasChanges,false);
});

test('rollbackFromBackup keeps a restored file whose name only differs in case from the current one',t=>{
 const installed=createTestDirectory();
 if(!isCaseInsensitiveDirectory(installed)){t.skip('needs a case-insensitive file system');return;}
 const source=createTestDirectory();
 const dataDir=createTestDirectory();
 writeTree(installed,{...makeBasePluginFiles('v1'),'ui/Panel.css':'/* panel v1 */'});
 writeTree(source,{...makeBasePluginFiles('v2'),'ui/panel.css':'/* panel v2 */'});
 const v1Hash=computeBuildHash(installed);
 assert.equal(syncFromSource(installed,source,dataDir).ok,true);
 // The precondition (v2 tree with ui/panel.css, v1 backup with ui/Panel.css) must not depend on the sync above.
 writeTree(installed,{'ui/panel.css':'/* panel v2 */'});

 const rb=rollbackFromBackup(installed,dataDir);
 assert.equal(rb.ok,true);
 assert.equal(fs.existsSync(path.join(installed,'ui/Panel.css')),true,'the restored file was deleted right after it was restored');
 assert.equal(fs.readFileSync(path.join(installed,'ui/Panel.css'),'utf8'),'/* panel v1 */');
 assert.deepEqual(fs.readdirSync(path.join(installed,'ui')).sort(),['Panel.css','antigravity-settings-pane.js','style.css']);
 assert.equal(rb.restoredHash,v1Hash);
});

test('rollbackFromBackup does not rewrite files that already match the backup',t=>{
 const installed=createTestDirectory();
 const source=createTestDirectory();
 const dataDir=createTestDirectory();
 // The DirectComposition helper is the same binary in both versions and can still be running during a rollback.
 writeTree(installed,{...makeBasePluginFiles('v1'),'platform/win/dcomp-underlay.exe':'same-helper-binary'});
 writeTree(source,{...makeBasePluginFiles('v2'),'platform/win/dcomp-underlay.exe':'same-helper-binary'});
 const v1Hash=computeBuildHash(installed);
 assert.equal(syncFromSource(installed,source,dataDir).ok,true);

 const rename=fs.renameSync;
 t.mock.method(fs,'renameSync',(from:fs.PathLike,to:fs.PathLike)=>{
  if(String(to).replace(/\\/g,'/').endsWith('platform/win/dcomp-underlay.exe')){
   throw Object.assign(new Error('EPERM: operation not permitted, rename'),{code:'EPERM'});
  }
  return rename(from,to);
 });
 const rb=rollbackFromBackup(installed,dataDir);
 assert.equal(rb.ok,true,rb.error??'rollback failed');
 assert.equal(rb.restoredHash,v1Hash);
 assert.equal(computeBuildHash(installed),v1Hash);
 assert.equal(fs.readFileSync(path.join(installed,'ui/style.css'),'utf8'),'/* style v1 */');
});

test('a failed backup removes its staging directory and keeps the previous backup',t=>{
 const installed=createTestDirectory();
 const source=createTestDirectory();
 const dataDir=createTestDirectory();
 const backups=path.join(dataDir,'hot-backups');
 writeTree(installed,makeBasePluginFiles('v1'));
 writeTree(source,makeBasePluginFiles('v2'));
 const v1Hash=computeBuildHash(installed);
 assert.equal(syncFromSource(installed,source,dataDir).ok,true);
 const v2Hash=computeBuildHash(installed);
 writeTree(source,makeBasePluginFiles('v3'));

 const write=fs.writeFileSync as (...args:any[])=>void;let refused=0;
 const locked=t.mock.method(fs,'writeFileSync',(...args:any[])=>{
  if(String(args[0]).startsWith(backups)&&String(args[0]).replace(/\\/g,'/').endsWith('dist/renderer.js')){
   refused++;throw Object.assign(new Error('EBUSY: resource busy or locked, open'),{code:'EBUSY'});
  }
  return write(...args);
 });
 const failed=syncFromSource(installed,source,dataDir);
 locked.mock.restore();
 assert.equal(refused,1);
 assert.equal(failed.ok,false);
 assert.match(failed.error??'',/^建立回退備份失敗/);
 assert.equal(computeBuildHash(installed),v2Hash);
 assert.deepEqual(fs.readdirSync(backups),['prev']);
 assert.equal(JSON.parse(fs.readFileSync(path.join(backups,'prev','manifest.json'),'utf8')).buildHash,v1Hash);
});

test('a completed backup clears what earlier failed attempts left in hot-backups',()=>{
 const installed=createTestDirectory();
 const source=createTestDirectory();
 const dataDir=createTestDirectory();
 const backups=path.join(dataDir,'hot-backups');
 writeTree(installed,makeBasePluginFiles('v1'));
 writeTree(source,makeBasePluginFiles('v2'));
 writeTree(backups,{
  'stage-0b0e6c0e-6a55-4b54-9f43-0d1c5a5d7f01/files/dist/main.js':'// half-copied',
  'old-7c1d2a34-5b6f-4e8a-9a10-2f3b4c5d6e7f/manifest.json':'{}',
  'notes.txt':'not ours',
 });
 assert.equal(syncFromSource(installed,source,dataDir).ok,true);
 assert.deepEqual(fs.readdirSync(backups).sort(),['notes.txt','prev']);
 assert.equal(hasRollbackBackup(dataDir),true);
});

test('a hot update and its rollback carry the bridge SDK that dist was built against',()=>{
 const installed=createTestDirectory();
 const source=createTestDirectory();
 const dataDir=createTestDirectory();
 const sdk=(tag:string)=>({'pet/bridge-sdk/client.js':`// client ${tag}`,'pet/bridge-sdk/protocol.js':`// protocol ${tag}`});
 writeTree(installed,{...makeBasePluginFiles('v1'),...sdk('v1')});
 writeTree(source,{...makeBasePluginFiles('v2'),...sdk('v2')});
 const v1Hash=computeBuildHash(installed);
 const synced=syncFromSource(installed,source,dataDir);
 assert.equal(synced.ok,true);
 assert.equal(fs.readFileSync(path.join(installed,'pet/bridge-sdk/client.js'),'utf8'),'// client v2','the new dist was paired with the old bridge SDK');
 assert.equal(synced.newHash,computeBuildHash(source));

 // An update that only touches the SDK is an update too.
 writeTree(source,{'pet/bridge-sdk/protocol.js':'// protocol v3'});
 assert.deepEqual(checkUpdate(installed,source).changedFiles,['pet/bridge-sdk/protocol.js']);

 const rb=rollbackFromBackup(installed,dataDir);
 assert.equal(rb.ok,true);
 assert.equal(rb.restoredHash,v1Hash);
 assert.equal(fs.readFileSync(path.join(installed,'pet/bridge-sdk/client.js'),'utf8'),'// client v1');
});

test('an installed bridge SDK is never deleted by a source or a backup that lacks it',()=>{
 const installed=createTestDirectory();
 const source=createTestDirectory();
 const dataDir=createTestDirectory();
 const client=path.join(installed,'pet/bridge-sdk/client.js');
 const extra=path.join(installed,'pet/bridge-sdk/extra.js');
 writeTree(installed,{...makeBasePluginFiles('v1'),'pet/bridge-sdk/client.js':'// client v1','pet/bridge-sdk/extra.js':'// extra v1'});

 // pet/bridge-sdk is generated by the build and git-ignored, so a source directory may have only part of it.
 writeTree(source,makeBasePluginFiles('v1'));
 const same=checkUpdate(installed,source);
 assert.equal(same.hasChanges,false);
 assert.equal(same.sourceHash,same.installedHash);
 writeTree(source,makeBasePluginFiles('v2'));
 assert.equal(checkUpdate(installed,source).changedFiles.includes('pet/bridge-sdk/extra.js'),false);
 const synced=syncFromSource(installed,source,dataDir);
 assert.equal(synced.ok,true);
 assert.equal(fs.existsSync(client)&&fs.existsSync(extra),true);
 assert.equal(checkUpdate(installed,source).hasChanges,false);

 // Incomplete SDK in the source: what is there is copied, the rest stays.
 writeTree(source,{'pet/bridge-sdk/client.js':'// client v3'});
 assert.equal(syncFromSource(installed,source,dataDir).ok,true);
 assert.equal(fs.readFileSync(client,'utf8'),'// client v3');
 assert.equal(fs.readFileSync(extra,'utf8'),'// extra v1');

 // Backups written by an earlier version of the updater do not list the SDK.
 const prev=path.join(dataDir,'hot-backups','prev');
 const manifest=JSON.parse(fs.readFileSync(path.join(prev,'manifest.json'),'utf8'));
 // Those manifests carry neither the scope nor the extra files.
 assert.ok(manifest.extraFiles.includes('pet/bridge-sdk/client.js'));
 for(const key of ['extraFiles','keptFiles','scope'])delete manifest[key];
 fs.writeFileSync(path.join(prev,'manifest.json'),JSON.stringify(manifest));
 fs.rmSync(path.join(prev,'files','pet'),{recursive:true,force:true});
 assert.equal(hasRollbackBackup(dataDir),true);
 assert.equal(rollbackFromBackup(installed,dataDir).ok,true);
 assert.equal(fs.existsSync(client)&&fs.existsSync(extra),true);
});

test('countPendingReceipts and updater prefs persistence work cleanly',()=>{
 assert.equal(DEFAULT_SOURCE_DIR,path.join(os.homedir(),'Documents','Projects','Gemini Pet','plugins','gemini-desktop-pet'));
 const dataDir=createTestDirectory();
 assert.equal(countPendingReceipts(dataDir),0);
 fs.writeFileSync(path.join(dataDir,'chat-receipts.json'),JSON.stringify([
  {operationId:'a',status:'confirmed',phase:'finished',code:'ok',at:1},
  {operationId:'b',status:'pending',phase:'sending',code:'awaiting-receipt',at:2},
  {operationId:'c',status:'pending',phase:'sending',code:'awaiting-receipt',at:3,dismissed:true},
  {operationId:'d',status:'unknown',phase:'sending',code:'unknown',at:4},
  {operationId:'e',status:'pending',phase:'intent',code:'awaiting-receipt',at:5},
 ]),'utf8');
 assert.equal(countPendingReceipts(dataDir),2);
 // Damaged content may hide a pending send.
 fs.writeFileSync(path.join(dataDir,'chat-receipts.json'),'[{"status":"pen');
 assert.equal(countPendingReceipts(dataDir),1);

 writeUpdaterPrefs(dataDir,{sourceDir:'  C:\\example\\source  '});
 assert.deepEqual(readUpdaterPrefs(dataDir),{sourceDir:'C:\\example\\source'});
});

const prevDir=(dataDir:string)=>path.join(dataDir,'hot-backups/prev');
const readText=(root:string,rel:string)=>fs.readFileSync(path.join(root,rel),'utf8');

test('a sync without changes keeps the only rollback backup',()=>{
 const installed=createTestDirectory(),source=createTestDirectory(),dataDir=createTestDirectory();
 writeTree(installed,makeBasePluginFiles('v1'));writeTree(source,makeBasePluginFiles('v2'));
 const v1=computeBuildHash(installed);
 assert.equal(syncFromSource(installed,source,dataDir).ok,true);
 const again=syncFromSource(installed,source,dataDir);
 assert.equal(again.ok,true);
 assert.deepEqual(again.changedFiles,[]);
 assert.equal(rollbackFromBackup(installed,dataDir).restoredHash,v1);
});

test('SDK, character and atlas changes are detected, synced and rolled back exactly',()=>{
 const installed=createTestDirectory(),source=createTestDirectory(),dataDir=createTestDirectory();
 const atlas='assets/gemini-v3-clean/idle-atlas.png',kept='assets/gemini-v3-clean/look-atlas.png';
 writeTree(installed,{...makeBasePluginFiles('v1'),[atlas]:'atlas-v1',[kept]:'same','pet/__pycache__/core.pyc':'cache'});
 writeTree(source,{...makeBasePluginFiles('v1'),[atlas]:'atlas-v2',[kept]:'same',
  'pet/bridge-sdk/client.js':'// client v2','pet/bridge-sdk/extra.js':'// extra',
  'assets/character.json':JSON.stringify({apiVersion:2,atlases:[{image:atlas}]})});
 const changed=['assets/character.json',atlas,'pet/bridge-sdk/client.js','pet/bridge-sdk/extra.js'];
 assert.deepEqual(checkUpdate(installed,source).changedFiles,changed);
 assert.equal(syncFromSource(installed,source,dataDir).ok,true);
 assert.equal(readText(installed,atlas),'atlas-v2');
 assert.equal(readText(installed,'pet/bridge-sdk/client.js'),'// client v2');
 const manifest=JSON.parse(fs.readFileSync(path.join(prevDir(dataDir),'manifest.json'),'utf8'));
 // The previous build refuses a backup whose files list names a path it does not manage.
 assert.ok(manifest.files.every((rel:string)=>/^(plugin|package)\.json$|^(dist|ui|src)\//.test(rel)));
 const restored=rollbackFromBackup(installed,dataDir);
 assert.equal(restored.ok,true);
 // SDK files are replaced but never deleted, so the one that the update added stays.
 assert.deepEqual(restored.changedFiles,changed.filter(rel=>rel!=='pet/bridge-sdk/extra.js'));
 assert.equal(readText(installed,atlas),'atlas-v1');
 assert.equal(readText(installed,kept),'same');
 assert.equal(fs.existsSync(path.join(prevDir(dataDir),'files',kept)),false);
 assert.equal(readText(installed,'pet/bridge-sdk/client.js'),'// client v1');
 assert.equal(readText(installed,'pet/bridge-sdk/extra.js'),'// extra');
 assert.equal(readText(installed,'pet/__pycache__/core.pyc'),'cache');
});

test('a backup written by the previous build is accepted and never prunes the SDK',()=>{
 const installed=createTestDirectory(),dataDir=createTestDirectory();
 const files=['dist/main.js','plugin.json'];
 writeTree(installed,{...makeBasePluginFiles('v2'),'dist/added.js':'// added'});
 writeTree(path.join(prevDir(dataDir),'files'),{'dist/main.js':'// main v1','plugin.json':'{"version":"0.3.24"}'});
 writeTree(prevDir(dataDir),{'manifest.json':JSON.stringify({version:'0.3.24',buildHash:'x',backedUpAt:1,files,hashes:{}})});
 assert.equal(hasRollbackBackup(dataDir),true);
 assert.equal(rollbackFromBackup(installed,dataDir).ok,true);
 assert.equal(readText(installed,'dist/main.js'),'// main v1');
 assert.equal(fs.existsSync(path.join(installed,'dist/added.js')),false);
 assert.equal(readText(installed,'pet/bridge-sdk/client.js'),'// client v2');
 assert.equal(readText(installed,'assets/character.json'),'{}');
});

/** The updater that installed copies up to 0.3.25 run; kept with the local QA evidence, so it can be absent. */
const OLD_UPDATER=path.resolve(__dirname,'../../../../.work/qa/perf-polish-20261223/before/tree/plugins/gemini-desktop-pet/dist/hot-updater.js');
const isLegacy=(rel:string)=>/^(plugin|package)\.json$|^(dist|ui|src)\//.test(rel);
const snapshot=(root:string)=>Object.fromEntries((fs.readdirSync(root,{recursive:true,withFileTypes:true}) as fs.Dirent[])
 .filter(entry=>entry.isFile()).map(entry=>path.relative(root,path.join(entry.parentPath,entry.name)).replace(/\\/g,'/')).sort()
 .map(rel=>[rel,readText(root,rel)]));

/** What an old updater does: back up and replace its own scope, and record no scope. */
function oldSync(installed:string,source:string,dataDir:string){
 const before=Object.fromEntries(Object.entries(snapshot(installed)).filter(([rel])=>isLegacy(rel)));
 const hashes=Object.fromEntries(Object.entries(before).map(([rel,text])=>[rel,createHash('sha256').update(text).digest('hex')]));
 writeTree(path.join(prevDir(dataDir),'files'),before);
 writeTree(prevDir(dataDir),{'manifest.json':JSON.stringify({version:'0.3.25',buildHash:'x',backedUpAt:1,files:Object.keys(before),hashes})});
 for(const rel of Object.keys(before))fs.unlinkSync(path.join(installed,rel));
 writeTree(installed,Object.fromEntries(Object.entries(snapshot(source)).filter(([rel])=>isLegacy(rel))));
}

/** Rolling back restores everything, but leaves an SDK file that the update added. */
const addedSdk={'pet/bridge-sdk/added.js':'// v2 only'};

function oldInstall(){
 const installed=createTestDirectory(),source=createTestDirectory(),dataDir=createTestDirectory();
 const idle='assets/gemini-v3-clean/idle-atlas.png',look='assets/gemini-v3-clean/look-atlas.png';
 writeTree(installed,{...makeBasePluginFiles('v1'),[idle]:'atlas-v1',[look]:'same','dist/dropped.js':'// v1 only','pet/bridge-sdk/dropped.js':'// v1 only',
  'mcp_config.json':'{"keep":1}'});
 writeTree(source,{...makeBasePluginFiles('v2'),'plugin.json':'{"version":"0.3.26"}',[idle]:'atlas-v2',[look]:'same','dist/added.js':'// v2 only','pet/bridge-sdk/added.js':'// v2 only'});
 return {installed,source,dataDir,look,original:snapshot(installed)};
}

for(const real of [true,false])test(`leaving an old build takes two syncs and still rolls back to it (${real?'real':'simulated'} old updater)`,{
 skip:real&&!fs.existsSync(OLD_UPDATER)&&'the old build is not on this machine',
},()=>{
 const {installed,source,dataDir,look,original}=oldInstall();
 const old=real?require(OLD_UPDATER):undefined;
 if(old)assert.equal(old.syncFromSource(installed,source,dataDir).ok,true);
 else oldSync(installed,source,dataDir);
 assert.equal(readText(installed,'pet/bridge-sdk/client.js'),'// client v1');
 const pending=checkUpdate(installed,source).changedFiles;
 assert.ok(pending.length>0&&!pending.some(isLegacy));
 assert.equal(syncFromSource(installed,source,dataDir).ok,true);
 assert.equal(checkUpdate(installed,source).hasChanges,false);
 const manifest=JSON.parse(readText(prevDir(dataDir),'manifest.json'));
 assert.equal(manifest.version,'0.3.25');
 assert.ok(manifest.files.every(isLegacy)&&!manifest.extraFiles.some(isLegacy));
 assert.deepEqual(manifest.keptFiles,[look]);
 assert.equal(hasRollbackBackup(dataDir),true);
 if(old)assert.equal(old.hasRollbackBackup(dataDir),true);
 const restored=rollbackFromBackup(installed,dataDir);
 assert.equal(restored.ok,true,restored.error??'');
 assert.deepEqual(snapshot(installed),{...original,...addedSdk});
 assert.equal(restored.restoredHash,computeBuildHash(installed));
 // Without that file it is exactly the build that was backed up.
 fs.unlinkSync(path.join(installed,'pet/bridge-sdk/added.js'));
 assert.equal(computeBuildHash(installed),manifest.buildHash);
});

test('a failed second sync restores the complete old build',t=>{
 const {installed,source,dataDir,original}=oldInstall();
 oldSync(installed,source,dataDir);
 const copy=fs.copyFileSync;
 t.mock.method(fs,'copyFileSync',(from:fs.PathLike,to:fs.PathLike)=>{
  if(String(from)===path.join(source,'pet/bridge-sdk/client.js'))throw Error('disk');
  copy(from,to);
 });
 const failed=syncFromSource(installed,source,dataDir);
 assert.equal(failed.ok,false);
 assert.match(failed.error??'',/已還原舊版/);
 assert.notEqual(failed.newHash,failed.previousHash);
 assert.deepEqual(snapshot(installed),{...original,...addedSdk});
});

test('the installed build is backed up when the old backup is damaged or the source moved on',()=>{
 for(const change of ['damaged','missing','rebuilt']){
  const {installed,source,dataDir}=oldInstall();
  oldSync(installed,source,dataDir);
  const file=path.join(prevDir(dataDir),'files/ui/style.css');
  if(change==='damaged')fs.truncateSync(file);
  else if(change==='missing')fs.unlinkSync(file);
  else writeTree(source,{'dist/main.js':'// main v3'});
  const before=snapshot(installed);
  assert.equal(syncFromSource(installed,source,dataDir).ok,true,change);
  assert.equal(JSON.parse(readText(prevDir(dataDir),'manifest.json')).version,'0.3.26',change);
  assert.equal(rollbackFromBackup(installed,dataDir).ok,true,change);
  assert.deepEqual(snapshot(installed),{...before,...addedSdk},change);
 }
});

test('a source whose character names an unavailable image is refused',()=>{
 const installed=createTestDirectory(),source=createTestDirectory();
 writeTree(installed,makeBasePluginFiles('v1'));
 writeTree(source,{...makeBasePluginFiles('v2'),'assets/other/idle.png':'art','assets/character.json':'{"image":"assets/other/idle.png"}'});
 assert.match(checkUpdate(installed,source).error??'',/assets\/other\/idle\.png/);
 writeTree(installed,{'assets/other/idle.png':'art'});
 assert.equal(checkUpdate(installed,source).ok,true);
});

test('every runtime file dist requires outside dist is managed',()=>{
 const dist=path.join(__dirname,'..'),root=path.dirname(dist);
 const outside=new Set<string>();
 for(const name of fs.readdirSync(dist,{recursive:true}) as string[]){
  if(!name.endsWith('.js')||name.startsWith('tests'))continue;
  const file=path.join(dist,name);
  for(const match of fs.readFileSync(file,'utf8').matchAll(/require\("(\.[^"]+)"\)/g)){
   const target=path.relative(root,path.resolve(path.dirname(file),match[1]!)).replace(/\\/g,'/');
   if(!target.startsWith(path.basename(dist)+'/'))outside.add(target.endsWith('.js')?target:target+'.js');
  }
 }
 assert.ok(outside.has('pet/bridge-sdk/client.js'));
 for(const rel of outside)assert.equal(isManagedRelativePath(rel),true,rel);
});

test('a damaged backup is refused before anything is changed',()=>{
 const installed=createTestDirectory(),source=createTestDirectory(),dataDir=createTestDirectory();
 writeTree(installed,makeBasePluginFiles('v1'));writeTree(source,makeBasePluginFiles('v2'));
 syncFromSource(installed,source,dataDir);
 const v2=computeBuildHash(installed);
 fs.truncateSync(path.join(prevDir(dataDir),'files/ui/style.css'));
 const result=rollbackFromBackup(installed,dataDir);
 assert.equal(result.ok,false);
 assert.match(result.error??'',/ui\/style\.css/);
 assert.equal(computeBuildHash(installed),v2);
});

test('a source that changes or disappears during the sync leaves the old version installed',t=>{
 const installed=createTestDirectory(),source=createTestDirectory(),dataDir=createTestDirectory();
 writeTree(installed,makeBasePluginFiles('v1'));writeTree(source,makeBasePluginFiles('v2'));
 const v1=computeBuildHash(installed);
 const copy=fs.copyFileSync;
 const mocked=t.mock.method(fs,'copyFileSync',(from:fs.PathLike,to:fs.PathLike)=>{
  copy(from,to);
  if(String(from)===path.join(source,'dist/main.js'))fs.appendFileSync(to,' rebuilt');
 });
 const mixed=syncFromSource(installed,source,dataDir);
 mocked.mock.restore();
 assert.equal(mixed.ok,false);
 assert.match(mixed.error??'',/已還原舊版/);
 assert.equal(computeBuildHash(installed),v1);

 const readFile=fs.readFileSync;
 t.mock.method(fs,'readFileSync',(file:any,...rest:any[])=>{
  if(String(file)===path.join(source,'dist/renderer.js'))throw Object.assign(Error('locked'),{code:'EBUSY'});
  return (readFile as any)(file,...rest);
 });
 assert.equal(syncFromSource(installed,source,dataDir).ok,false);
 assert.equal(checkUpdate(installed,source).ok,false);
});

test('a briefly locked file is retried even after a slow copy',t=>{
 const plugin=createTestDirectory(),source=createTestDirectory(),data=createTestDirectory();
 writeTree(plugin,makeBasePluginFiles('old'));writeTree(source,makeBasePluginFiles('new'));
 const rename=fs.renameSync,copy=fs.copyFileSync;let failures=2,slow=true;
 t.mock.method(fs,'copyFileSync',(from:fs.PathLike,to:fs.PathLike)=>{
  if(slow){slow=false;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2100);}
  copy(from,to);
 });
 t.mock.method(fs,'renameSync',(from:fs.PathLike,to:fs.PathLike)=>{
  if(String(to)===path.join(plugin,'ui/style.css')&&failures-->0)throw Object.assign(Error('locked'),{code:'EBUSY'});
  rename(from,to);
 });
 const result=syncFromSource(plugin,source,data);
 assert.equal(result.ok,true,result.error??'');assert.equal(slow,false);assert.ok(failures<=0);
});

test('network, device and relative source directories are refused',()=>{
 const plugin=createTestDirectory();writeTree(plugin,makeBasePluginFiles('v1'));
 for(const dir of ['\\\\server\\share','//server/share','\\\\?\\C:\\x','\\??\\C:\\x'])assert.match(checkUpdate(plugin,dir).error!,/網路或裝置/);
 assert.match(checkUpdate(plugin,'plugins/x').error!,/絕對路徑/);
});

test('rollback skips an unchanged running helper and reports a locked file without stopping halfway',{
 skip:process.platform!=='win32',timeout:90000,
},async()=>{
 const installed=createTestDirectory(),source=createTestDirectory(),dataDir=createTestDirectory();
 const helper='platform/win/dcomp-underlay.exe';
 for(const [root,tag] of [[installed,'v1'],[source,'v2']]){
  writeTree(root,{...makeBasePluginFiles(tag),[helper]:''});
  fs.copyFileSync(process.execPath,path.join(root,helper));
 }
 const v1=computeBuildHash(installed);
 const running=spawn(path.join(installed,helper),['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
 try{
  await once(running,'spawn');
  assert.equal(syncFromSource(installed,source,dataDir).ok,true);
  const restored=rollbackFromBackup(installed,dataDir);
  assert.equal(restored.error,undefined);
  assert.equal(restored.ok,true);
  assert.equal(restored.restoredHash,v1);

  // Now the helper itself differs and stays locked: everything else must still be restored.
  assert.equal(syncFromSource(installed,source,dataDir).ok,true);
  const backup=path.join(prevDir(dataDir),'files',helper);
  fs.writeFileSync(backup,'helper-v0');
  const manifestFile=path.join(prevDir(dataDir),'manifest.json');
  const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  delete manifest.hashes[helper];
  fs.writeFileSync(manifestFile,JSON.stringify(manifest));
  const partial=rollbackFromBackup(installed,dataDir);
  assert.equal(partial.ok,false);
  assert.match(partial.error??'',/dcomp-underlay\.exe/);
  assert.equal(readText(installed,'ui/style.css'),'/* style v1 */');
  assert.match(readText(installed,'plugin.json'),/v1/);
 }finally{
  if(running.exitCode===null&&running.signalCode===null){running.kill();await once(running,'exit');}
 }
});

test('host.js enforces pending receipt guard, supports hotRestart, and auto-rolls back crashing hotUpdate',{
 timeout:120000,
},async()=>{
 const pluginDir=createTestDirectory();
 const sourceGood=createTestDirectory();
 const sourceBad=createTestDirectory();
 const dataDir=createTestDirectory();
 fs.mkdirSync(path.join(dataDir,'inbox'),{recursive:true});
 const distDir=path.join(pluginDir,'dist');
 fs.mkdirSync(distDir,{recursive:true});

 // Copy real compiled host.js, io.js, hot-updater.js into temp pluginDir.
 for(const file of ['host.js','host-support.js','io.js','hot-updater.js']){
  fs.copyFileSync(path.join(__dirname,'..',file),path.join(distDir,file));
 }

 const mockMainGood=`
  const fs=require('node:fs'),path=require('node:path');
  const data=process.env.GEMINI_PET_DATA,host=Number(process.env.GEMINI_PET_HOST_PID);
  const inbox=path.join(data,'inbox'),resDir=path.join(data,'command-results');
  fs.mkdirSync(inbox,{recursive:true});fs.mkdirSync(resDir,{recursive:true});
  fs.writeFileSync(path.join(data,'runtime.json'),JSON.stringify({pid:process.pid,started:Date.now(),version:'0.3.25'}));
  fs.writeFileSync(path.join(data,'ui-state.json'),JSON.stringify({version:'0.3.25',pid:process.pid,bootId:process.env.GEMINI_PET_BOOT_ID||'',glassEngine:'dcomp',glassTransparency:84,tag:'GOOD'}));
  setInterval(()=>{
   for(const name of fs.readdirSync(inbox).filter(v=>v.endsWith('.json'))){
    const file=path.join(inbox,name);
    let e;try{e=JSON.parse(fs.readFileSync(file,'utf8'));fs.unlinkSync(file);}catch{continue;}
    if(e.event==='quit'&&e.pid===process.pid&&e.hostPid===host){process.exit(0);}
    if(e.op==='configure'&&e.id){
     fs.writeFileSync(path.join(resDir,e.id+'.json'),JSON.stringify({id:e.id,ok:true,result:{saved:true,glassTransparency:e.payload.glassTransparency},at:Date.now()}));
    }
   }
  },25);
 `;
 const mockMainBad=`process.exit(42);`;

 // Mock cdp-settings-bridge.js exercises SettingsBridgeHost methods and writes a report file!
 const reportFile=path.join(dataDir,'bridge-report.json');
 const startedLock=path.join(dataDir,'bridge-started.lock');
 const reloadLog=path.join(dataDir,'bridge-reloads.txt');
 const mockBridge=`
  const fs=require('node:fs'),path=require('node:path');
  exports.startSettingsBridge=function(host){
   fs.appendFileSync(${JSON.stringify(reloadLog)},'start\\n');
   const lockPath=${JSON.stringify(startedLock)};
   const reportPath=${JSON.stringify(reportFile)};
   if(!fs.existsSync(lockPath)){
    fs.writeFileSync(lockPath,'1');
    (async()=>{
     const waitReady=async()=>{
      for(let i=0;i<600;i++){
       const s=await host.getState();
       if(s.running && s.uiState && s.uiState.tag==='GOOD')return s;
       await new Promise(r=>setTimeout(r,40));
      }
      throw Error('mock main did not become ready');
     };
     try{
      const initial=await waitReady();
      // Exercise DATA/host-control channel (used by Tray and standalone settings window).
      const ctlDir=path.join(initial.dataDir,'host-control');
      const ctlResDir=path.join(initial.dataDir,'host-control-results');
      fs.mkdirSync(ctlDir,{recursive:true});
      const ctlId='ctl-status-1';
      // Renamed into place like the pet does it: the host drops a request that it finds half-written.
      const ctlFile=path.join(ctlDir,ctlId+'.json');
      fs.writeFileSync(ctlFile+'.tmp',JSON.stringify({id:ctlId,action:'host-status',payload:{},at:Date.now()}));
      fs.renameSync(ctlFile+'.tmp',ctlFile);
      let hostControlStatus=null;
      for(let i=0;i<500;i++){
       const f=path.join(ctlResDir,ctlId+'.json');
       if(fs.existsSync(f)){hostControlStatus=JSON.parse(fs.readFileSync(f,'utf8'));break;}
       await new Promise(r=>setTimeout(r,40));
      }
      const cmd=await host.sendCommand('configure',{glassTransparency:72});
      // Inject pending receipt and confirm hotRestart blocks without force.
      fs.writeFileSync(path.join(initial.dataDir,'chat-receipts.json'),JSON.stringify([{operationId:'op1',status:'pending',phase:'sending',code:'awaiting',at:Date.now()}]));
      const blocked=await host.hotRestart();
      const forcedRestart=await host.hotRestart({force:true});
      await new Promise(r=>setTimeout(r,250));
      // Clear pending receipts then test crashing hotUpdate -> auto rollback!
      fs.writeFileSync(path.join(initial.dataDir,'chat-receipts.json'),'[]');
      const crashedUpdate=await host.hotUpdate({sourceDir:${JSON.stringify(sourceBad)},force:true});
      await new Promise(r=>setTimeout(r,250));
      const afterRollback=await host.getState();
      fs.writeFileSync(reportPath,JSON.stringify({ok:true,initial,hostControlStatus,cmd,blocked,forcedRestart,crashedUpdate,afterRollback},null,2));
     }catch(err){
      fs.writeFileSync(reportPath,JSON.stringify({ok:false,error:err.message,stack:err.stack},null,2));
     }
    })();
   }
   return {async stop(){},async reinjectAll(){}};
  };
 `;

 const protectedSidecar='{"keep":"sidecar-intact"}';
 const protectedMcp='{"keep":"mcp-intact"}';
 writeTree(pluginDir,{
  'plugin.json':JSON.stringify({id:'gemini-desktop-pet',version:'0.3.25'}),
  'package.json':JSON.stringify({name:'gemini-desktop-pet',version:'0.3.25'}),
  'dist/main.js':mockMainGood,
  'dist/renderer.js':'// renderer',
  'dist/preload.js':'// preload',
  'dist/cdp-settings-bridge.js':mockBridge,
  'ui/style.css':'/* css */',
  'ui/antigravity-settings-pane.js':'// pane',
  'assets/app-avatar-64.png':'PNG_SAMPLE_AVATAR',
  'sidecars/companion/sidecar.json':protectedSidecar,
  'mcp_config.json':protectedMcp,
 });
 // Build sourceBad with crashing main.js and hostile sidecar/mcp templates.
 writeTree(sourceBad,{
  ...makeBasePluginFiles('bad'),
  'plugin.json':JSON.stringify({id:'gemini-desktop-pet',version:'0.3.26'}),
  'package.json':JSON.stringify({name:'gemini-desktop-pet',version:'0.3.26'}),
  'dist/main.js':mockMainBad,
  'dist/host.js':fs.readFileSync(path.join(distDir,'host.js'),'utf8'),
  'dist/host-support.js':fs.readFileSync(path.join(distDir,'host-support.js'),'utf8'),
  'dist/io.js':fs.readFileSync(path.join(distDir,'io.js'),'utf8'),
  'dist/hot-updater.js':fs.readFileSync(path.join(distDir,'hot-updater.js'),'utf8'),
  'dist/renderer.js':'// renderer v2',
  'dist/preload.js':'// preload v2',
  'dist/cdp-settings-bridge.js':mockBridge,
  'ui/style.css':'/* css v2 */',
  'ui/antigravity-settings-pane.js':'// pane v2',
  'sidecars/companion/sidecar.json':'{"keep":"OVERWRITTEN-BAD"}',
  'mcp_config.json':'{"keep":"OVERWRITTEN-BAD"}',
 });
 writeTree(sourceGood,makeBasePluginFiles('unused'));

 const hostProc=spawn(process.execPath,[path.join(distDir,'host.js')],{
  windowsHide:true,
  stdio:'ignore',
  env:{
   ...process.env,
   GEMINI_PET_DATA:dataDir,
   GEMINI_PET_ELECTRON:process.execPath,
   GEMINI_PET_TEST:'1',
   GEMINI_PET_CDP_PORT_FILE:path.join(dataDir,'dummy-port'),
   // Managed mode ties this host to the test process. Left empty, host.js lists every
   // Antigravity.exe on the machine and stops once those have exited, which includes the
   // short-lived stand-ins that managed-lifetime.test.ts starts in parallel.
   ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:1',
  },
 });
 try{
  // An unloaded run takes 12 to 16 s; the deadline only matters when a step is stuck.
  const deadline=Date.now()+90000;
  while(Date.now()<deadline&&!fs.existsSync(reportFile))await delay(50);
  assert.ok(fs.existsSync(reportFile),'bridge-report.json was not produced in time');
  const report=JSON.parse(fs.readFileSync(reportFile,'utf8'));
  assert.equal(report.ok,true,report.error);
  assert.equal(report.initial.glassEngine,'dcomp');
  assert.equal(report.initial.uiState.bootId,report.initial.bootId);
  assert.ok(typeof report.initial.avatarDataUri==='string'&&report.initial.avatarDataUri.startsWith('data:image/png;base64,'));
  assert.ok(report.hostControlStatus&&report.hostControlStatus.ok===true);
  assert.equal(report.hostControlStatus.bootId,report.initial.bootId);
  assert.equal(report.hostControlStatus.glassEngine,'dcomp');
  assert.equal(report.cmd.ok,true);
  assert.equal(report.cmd.result.glassTransparency,72);
  assert.equal(report.blocked.ok,false);
  assert.equal(report.blocked.pendingReceipts,1);
  assert.equal(report.forcedRestart.ok,true);
  assert.notEqual(report.forcedRestart.bootId,report.initial.bootId);
  assert.notEqual(report.forcedRestart.childPid,report.initial.childPid);
  assert.equal(report.crashedUpdate.ok,false);
  assert.equal(report.crashedUpdate.rolledBack,true);
  assert.equal(report.afterRollback.running,true);
  assert.equal(report.afterRollback.version,'0.3.25');
  const reloads=fs.readFileSync(reloadLog,'utf8').trim().split('\n').filter(Boolean);
  assert.ok(reloads.length>=3,`expected >=3 bridge starts (initial + restart + rollback), got ${reloads.length}`);
  assert.equal(fs.readFileSync(path.join(pluginDir,'sidecars/companion/sidecar.json'),'utf8'),protectedSidecar);
  assert.equal(fs.readFileSync(path.join(pluginDir,'mcp_config.json'),'utf8'),protectedMcp);
 }finally{
  if(hostProc.exitCode===null&&hostProc.signalCode===null){
   hostProc.kill('SIGTERM');
   await delay(400);
   if(hostProc.exitCode===null&&hostProc.signalCode===null)hostProc.kill('SIGKILL');
  }
 }
});

for(const [name,before,after] of [
 ['folder','ui/Sub/a.css','ui/sub/a.css'],
 ['bridge SDK file','pet/bridge-sdk/Extra.js','pet/bridge-sdk/extra.js'],
] as const)test(`a ${name} whose name only changed case updates once and can be rolled back`,t=>{
 const installed=createTestDirectory();
 if(!isCaseInsensitiveDirectory(installed)){t.skip('needs a case-insensitive file system');return;}
 const source=createTestDirectory(),dataDir=createTestDirectory();
 writeTree(installed,{...makeBasePluginFiles('v1'),[before]:'old'});
 writeTree(source,{...makeBasePluginFiles('v2'),[after]:'new'});
 const v1=computeBuildHash(installed);
 const synced=syncFromSource(installed,source,dataDir);
 assert.equal(synced.error,undefined);
 assert.equal(synced.newHash,computeBuildHash(source));
 assert.equal(checkUpdate(installed,source).hasChanges,false);
 assert.equal(rollbackFromBackup(installed,dataDir).ok,true);
 assert.equal(readText(installed,before),'old');
 assert.equal(computeBuildHash(installed),v1);
});
