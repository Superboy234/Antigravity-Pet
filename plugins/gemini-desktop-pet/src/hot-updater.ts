import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {atomic,read} from './io';

export const DEFAULT_SOURCE_DIR=path.join(os.homedir(),'Documents','Projects','Gemini Pet','plugins','gemini-desktop-pet');

export const REQUIRED_SOURCE_FILES=[
 'plugin.json',
 'dist/main.js',
 'dist/host.js',
 'dist/renderer.js',
 'dist/preload.js',
 'ui/style.css',
 'ui/antigravity-settings-pane.js',
 'pet/bridge-sdk/client.js',
 'pet/bridge-sdk/session.js',
 'pet/bridge-sdk/protocol.js',
 'pet/bridge-sdk/address.js',
 'pet/bridge-sdk/companion-contract.js',
 'assets/character.json',
] as const;

interface ManagedScope {
 files:readonly string[];
 dirs:readonly string[];
 atlasDirs:readonly string[];
}

/** What builds up to 0.3.25 managed. They must still accept manifest.files, and a manifest without a scope means this one. */
const LEGACY_SCOPE:ManagedScope={files:[
 'plugin.json',
 'package.json',
 'assets/app-avatar.png',
 'assets/app-avatar-64.png',
 'assets/app-icon.ico',
 'platform/win/dcomp-underlay.cs',
 'platform/win/dcomp-underlay.exe',
],dirs:['dist','ui','src'],atlasDirs:[]};
const MANAGED_SCOPE:ManagedScope={
 files:[
  ...LEGACY_SCOPE.files,
  'assets/character.json',
  'assets/preview.png',
  'pet/core.py',
  'pet/mcp_wrapper.py',
  'platform/foreground.py',
  'platform/observe.py',
 ],
 dirs:[...LEGACY_SCOPE.dirs,'pet/bridge-sdk'],
 atlasDirs:['assets/gemini-v3-clean'],
};
// dist loads the bridge SDK from here, so the two have to change together. The build generates this directory and git
// ignores it: a source tree or an older backup may lack files, hence they are replaced but never deleted.
const BRIDGE_SDK_DIR='pet/bridge-sdk';
const ATLAS_SUFFIX='-atlas.png';
const HOST_FILES=new Set(['dist/host.js','dist/host-support.js','dist/io.js']);
const LOCK_RETRY_BUDGET_MS=2000;
const PROTECTED_TOP_SEGMENTS=new Set(['sidecars','node_modules','data','.git','.work','backups']);
const PROTECTED_FILES=new Set(['mcp_config.json']);

export interface HotUpdateCheckResult {
 ok:boolean;
 sourceDir:string;
 installedHash:string;
 sourceHash:string;
 changedFiles:string[];
 hasChanges:boolean;
 error?:string;
}

export interface HotSyncResult {
 ok:boolean;
 changedFiles:string[];
 previousHash:string;
 newHash:string;
 backupDir?:string;
 leftoverFiles?:string[];
 error?:string;
}

export interface HotRollbackResult {
 ok:boolean;
 restoredHash?:string;
 filesRestored?:number;
 changedFiles?:string[];
 leftoverFiles?:string[];
 error?:string;
}

export interface UpdaterPrefs {
 sourceDir:string;
}

interface BackupManifest {
 version:string;
 buildHash:string;
 backedUpAt:number;
 files:string[];
 extraFiles?:string[];
 /** Atlases the update leaves alone: not copied, but part of the backed-up version. */
 keptFiles?:string[];
 scope?:ManagedScope;
 hashes:Record<string,string>;
}

export function normalizeRelPath(relPath:string):string{
 return relPath.replace(/\\/g,'/').replace(/^\/+/,'');
}

export function isProtectedPath(relPath:string):boolean{
 const norm=normalizeRelPath(relPath);
 if(!norm||norm.includes('..')||norm.includes(':')||norm.startsWith('/'))return true;
 const lower=norm.toLowerCase();
 if(PROTECTED_FILES.has(lower))return true;
 const first=lower.split('/')[0];
 if(PROTECTED_TOP_SEGMENTS.has(first))return true;
 if(lower.endsWith('.tmp'))return true;
 return false;
}

function isAtlasPath(norm:string,atlasDirs:readonly string[]=MANAGED_SCOPE.atlasDirs):boolean{
 return norm.endsWith(ATLAS_SUFFIX)&&atlasDirs.includes(path.posix.dirname(norm));
}

function inScope(norm:string,scope:ManagedScope):boolean{
 return scope.files.includes(norm)||scope.dirs.some(dir=>norm.startsWith(dir+'/'))||isAtlasPath(norm,scope.atlasDirs);
}

export function isManagedRelativePath(relPath:string):boolean{
 const norm=normalizeRelPath(relPath);
 return !isProtectedPath(norm)&&inScope(norm,MANAGED_SCOPE);
}

/** The running supervisor keeps its own code until the sidecar itself restarts. */
export function needsHostRestart(changedFiles:readonly string[]):boolean{
 return changedFiles.some(rel=>HOST_FILES.has(rel));
}

/** The dist/ of this directory gets copied and executed, so network and device paths are refused before any fs call. */
export function sourceDirPolicyError(sourceDir:string):string{
 if(/^[\\/]{2}/.test(sourceDir)||/^[\\/]\?\?[\\/]/.test(sourceDir))return '來源更新目錄不支援網路或裝置路徑，請改用本機目錄';
 if(!path.isAbsolute(sourceDir)&&!path.win32.isAbsolute(sourceDir))return '來源更新目錄必須是完整的絕對路徑';
 return '';
}

function sha256File(filePath:string):string{
 const hash=createHash('sha256');
 hash.update(fs.readFileSync(filePath));
 return hash.digest('hex');
}

function walkManagedDir(rootDir:string,relPrefix:string,out:Map<string,string>){
 const dirPath=path.join(rootDir,relPrefix);
 let entries:fs.Dirent[];
 try{entries=fs.readdirSync(dirPath,{withFileTypes:true});}
 catch{return;}
 entries.sort((a,b)=>a.name.localeCompare(b.name));
 for(const entry of entries){
  const rel=normalizeRelPath(relPrefix?`${relPrefix}/${entry.name}`:entry.name);
  if(isProtectedPath(rel))continue;
  if(entry.isSymbolicLink())continue;
  if(entry.isDirectory()){
   walkManagedDir(rootDir,rel,out);
  }else if(entry.isFile()&&isManagedRelativePath(rel)){
   out.set(rel,sha256File(path.join(rootDir,rel)));
  }
 }
}

export function collectManagedHashes(rootDir:string,options?:{atlases?:boolean}):Map<string,string>{
 const hashes=new Map<string,string>();
 if(!rootDir)return hashes;
 try{if(!fs.statSync(rootDir).isDirectory())return hashes;}catch{return hashes;}
 for(const file of [...MANAGED_SCOPE.files].sort()){
  const abs=path.join(rootDir,file);
  try{
   const stat=fs.lstatSync(abs);
   if(stat.isFile()&&!stat.isSymbolicLink())hashes.set(file,sha256File(abs));
  }catch{}
 }
 for(const dir of MANAGED_SCOPE.dirs){
  walkManagedDir(rootDir,dir,hashes);
 }
 if(options?.atlases!==false)for(const dir of MANAGED_SCOPE.atlasDirs){
  let entries:fs.Dirent[];
  try{entries=fs.readdirSync(path.join(rootDir,dir),{withFileTypes:true});}
  catch{continue;}
  for(const entry of entries){
   if(entry.isFile()&&entry.name.endsWith(ATLAS_SUFFIX))hashes.set(`${dir}/${entry.name}`,sha256File(path.join(rootDir,dir,entry.name)));
  }
 }
 return hashes;
}

function isBridgeSdkFile(rel:string):boolean{
 return rel.startsWith(BRIDGE_SDK_DIR+'/');
}

/** What the managed files will be after an update: the source, plus the installed SDK files it does not provide. */
function collectSourceHashes(sourceDir:string,installedMap:Map<string,string>):Map<string,string>{
 const hashes=collectManagedHashes(sourceDir);
 // A name that only changed case is the same file on Windows, not one the source left out.
 const provided=new Set([...hashes.keys()].map(rel=>rel.toLowerCase()));
 for(const [rel,hash] of installedMap){
  if(isBridgeSdkFile(rel)&&!provided.has(rel.toLowerCase()))hashes.set(rel,hash);
 }
 return hashes;
}

/** The 32 MB of atlases are compared and synced, but stay out of the build hash because the pet computes it while starting. */
export function hashFromMap(hashes:Map<string,string>):string{
 const files=[...hashes.keys()].filter(rel=>!isAtlasPath(rel)).sort();
 if(!files.length)return '000000000000';
 const h=createHash('sha256');
 for(const rel of files){
  h.update(rel);
  h.update('\0');
  h.update(hashes.get(rel)!);
  h.update('\n');
 }
 return h.digest('hex').slice(0,12);
}

export function computeBuildHash(rootDir:string):string{
 return hashFromMap(collectManagedHashes(rootDir,{atlases:false}));
}

export function readPluginVersion(pluginDir:string):string{
 const manifest=read<{version?:unknown}>(path.join(pluginDir,'plugin.json'),{});
 return typeof manifest?.version==='string'&&manifest.version.trim()?manifest.version.trim():'0.0.0';
}

/** The images named by the source character must arrive with it, or the updated pet cannot load its character. */
function unavailableImages(pluginDir:string,sourceDir:string,sourceMap:Map<string,string>):string[]{
 const character=read<any>(path.join(sourceDir,'assets/character.json'),{});
 const named:unknown[]=Array.isArray(character?.atlases)?character.atlases.map((atlas:any)=>atlas?.image):[character?.image];
 return named.filter((image):image is string=>typeof image==='string').map(normalizeRelPath).filter(rel=>{
  if(sourceMap.has(rel))return false;
  try{return sha256File(path.join(sourceDir,rel))!==sha256File(path.join(pluginDir,rel));}catch{return true;}
 });
}

function inspectUpdate(pluginDir:string,sourceDir:string){
 const trimmed=typeof sourceDir==='string'?sourceDir.trim():'';
 let installedMap=new Map<string,string>(),sourceMap=new Map<string,string>(),installedHash='';
 const refuse=(error:string)=>({
  result:{ok:false,sourceDir:trimmed,installedHash,sourceHash:'',changedFiles:[],hasChanges:false,error} as HotUpdateCheckResult,
  installedMap,sourceMap,
 });
 try{
  installedMap=collectManagedHashes(pluginDir);
  installedHash=hashFromMap(installedMap);
 }catch(error){
  return refuse(`讀取已安裝檔案失敗：${(error as Error).message}`);
 }
 if(!trimmed)return refuse('尚未設定來源更新目錄');
 const denied=sourceDirPolicyError(trimmed);
 if(denied)return refuse(denied);
 try{
  if(!fs.statSync(trimmed).isDirectory())return refuse('來源路徑不是有效目錄');
 }catch{
  return refuse('來源更新目錄不存在');
 }
 const missing:string[]=[];
 for(const req of REQUIRED_SOURCE_FILES){
  const abs=path.join(trimmed,req);
  try{
   const stat=fs.lstatSync(abs);
   if(!stat.isFile()||stat.isSymbolicLink())missing.push(req);
  }catch{
   missing.push(req);
  }
 }
 if(missing.length)return refuse(`來源目錄缺少必要建置檔：${missing.join(', ')}`);
 try{sourceMap=collectSourceHashes(trimmed,installedMap);}
 catch(error){return refuse(`讀取來源檔案失敗：${(error as Error).message}`);}
 const images=unavailableImages(pluginDir,trimmed,sourceMap);
 if(images.length)return refuse(`來源角色圖檔缺少或不在熱更新範圍，請改用完整安裝：${images.join(', ')}`);
 const allKeys=new Set<string>([...installedMap.keys(),...sourceMap.keys()]);
 const changedFiles=[...allKeys].filter(rel=>installedMap.get(rel)!==sourceMap.get(rel)).sort();
 const result:HotUpdateCheckResult={
  ok:true,
  sourceDir:trimmed,
  installedHash,
  sourceHash:hashFromMap(sourceMap),
  changedFiles,
  hasChanges:changedFiles.length>0,
 };
 return {result,installedMap,sourceMap};
}

export function checkUpdate(pluginDir:string,sourceDir:string):HotUpdateCheckResult{
 return inspectUpdate(pluginDir,sourceDir).result;
}

/** retry is the waiting time left for one whole run; time spent copying does not count. */
function atomicCopyFile(src:string,dest:string,retry:{ms:number}){
 fs.mkdirSync(path.dirname(dest),{recursive:true});
 const tmp=`${dest}.${randomUUID()}.tmp`;
 try{
  fs.copyFileSync(src,tmp);
  for(;;){
   try{fs.renameSync(tmp,dest);return;}
   catch(error){
    if(!['EPERM','EBUSY','EACCES'].includes((error as NodeJS.ErrnoException).code??'')||retry.ms<=0)throw error;
    retry.ms-=100;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
   }
  }
 }catch(error){
  try{fs.unlinkSync(tmp);}catch{}
  throw error;
 }
}

/** Returns the files that are still there. A name that is a wanted file in another case is left alone. */
function removeFiles(pluginDir:string,files:string[],wanted:Iterable<string>):string[]{
 const byLower=new Map([...wanted].map(rel=>[rel.toLowerCase(),rel] as const));
 return files.filter(rel=>{
  if(isCaseAlias(pluginDir,rel,byLower.get(rel.toLowerCase())))return false;
  try{fs.unlinkSync(path.join(pluginDir,rel));return false;}
  catch(error){return (error as NodeJS.ErrnoException).code!=='ENOENT';}
 });
}

// On a case-insensitive file system a wanted file whose name differs only in case from a stale one is
// the very same directory entry, so deleting the stale name would delete the file that was just written.
function isCaseAlias(rootDir:string,rel:string,wanted:string|undefined):boolean{
 if(wanted===undefined)return false;
 try{
  const a=fs.statSync(path.join(rootDir,rel),{bigint:true});
  const b=fs.statSync(path.join(rootDir,wanted),{bigint:true});
  return a.dev===b.dev&&a.ino===b.ino;
 }catch{
  return false;
 }
}

/** Windows keeps a folder's old spelling when a file is written through a new one, and the file would then never match. */
function alignDirCase(rootDir:string,rel:string){
 let parent=rootDir;
 for(const name of rel.split('/').slice(0,-1)){
  const wanted=path.join(parent,name);
  if(!fs.existsSync(wanted))return;
  const names=fs.readdirSync(parent);
  const actual=names.includes(name)?undefined:names.find(entry=>entry.toLowerCase()===name.toLowerCase());
  if(actual)fs.renameSync(path.join(parent,actual),wanted);
  parent=wanted;
 }
}

function backupDirPath(dataDir:string){
 return path.join(dataDir,'hot-backups','prev');
}

function backupFiles(manifest:BackupManifest|null):string[]{
 if(!manifest||!Array.isArray(manifest.files)||!manifest.files.length)return [];
 return [...manifest.files,...(Array.isArray(manifest.extraFiles)?manifest.extraFiles:[])];
}

function backupScope(manifest:BackupManifest):ManagedScope{
 const scope=manifest.scope;
 return scope&&[scope.files,scope.dirs,scope.atlasDirs].every(Array.isArray)?scope:LEGACY_SCOPE;
}

export function hasRollbackBackup(dataDir:string):boolean{
 const dir=backupDirPath(dataDir);
 const files=backupFiles(read<BackupManifest|null>(path.join(dir,'manifest.json'),null));
 return files.length>0&&files.every(rel=>isManagedRelativePath(rel)&&fs.existsSync(path.join(dir,'files',rel)));
}

/**
 * Updaters up to 0.3.25 leave the newer managed files behind, so leaving such a build takes a second sync.
 * That sync must keep the backed-up old build, not replace it with the half-updated one.
 */
function buildToKeep(dir:string,installedMap:Map<string,string>,sourceMap:Map<string,string>):{version:string;contents:Map<string,Buffer>}|undefined{
 const manifest=read<BackupManifest|null>(path.join(dir,'manifest.json'),null);
 if(!manifest||manifest.scope||manifest.extraFiles||!backupFiles(manifest).length)return undefined;
 if([...installedMap.keys(),...sourceMap.keys()].some(rel=>inScope(rel,LEGACY_SCOPE)&&installedMap.get(rel)!==sourceMap.get(rel)))return undefined;
 const contents=new Map<string,Buffer>();
 try{
  for(const rel of manifest.files){
   if(!isManagedRelativePath(rel)||!inScope(rel,LEGACY_SCOPE))return undefined;
   const content=fs.readFileSync(path.join(dir,'files',rel));
   if(createHash('sha256').update(content).digest('hex')!==manifest.hashes?.[rel])return undefined;
   contents.set(rel,content);
  }
 }catch{return undefined;}
 return {version:manifest.version,contents};
}

function createBackup(pluginDir:string,dataDir:string,installedMap:Map<string,string>,sourceMap:Map<string,string>):string{
 const backupsRoot=path.join(dataDir,'hot-backups');
 fs.mkdirSync(backupsRoot,{recursive:true});
 const stage=path.join(backupsRoot,`stage-${randomUUID()}`);
 const target=backupDirPath(dataDir);
 const old=path.join(backupsRoot,`old-${randomUUID()}`);
 try{
  const stageFiles=path.join(stage,'files');
  fs.mkdirSync(stageFiles,{recursive:true});
  const keptFiles=[...installedMap.keys()].filter(rel=>isAtlasPath(rel)&&installedMap.get(rel)===sourceMap.get(rel)).sort();
  const older=buildToKeep(backupDirPath(dataDir),installedMap,sourceMap);
  const installed=[...installedMap.keys()].filter(rel=>isManagedRelativePath(rel)&&!keptFiles.includes(rel));
  const files=(older?[...older.contents.keys(),...installed.filter(rel=>!inScope(rel,LEGACY_SCOPE))]:installed).sort();
  const staged=new Map<string,string>();
  for(const rel of files){
   const dest=path.join(stageFiles,rel);
   fs.mkdirSync(path.dirname(dest),{recursive:true});
   // Hash the bytes being written: reading 160 new files back takes seconds under a virus scanner while the pet is down.
   const content=older?.contents.get(rel)??fs.readFileSync(path.join(pluginDir,rel));
   fs.writeFileSync(dest,content);
   staged.set(rel,createHash('sha256').update(content).digest('hex'));
  }
  const manifest:BackupManifest={
   version:older?.version??readPluginVersion(pluginDir),
   buildHash:hashFromMap(staged),
   backedUpAt:Date.now(),
   files:files.filter(rel=>inScope(rel,LEGACY_SCOPE)),
   extraFiles:files.filter(rel=>!inScope(rel,LEGACY_SCOPE)),
   keptFiles,
   scope:MANAGED_SCOPE,
   hashes:Object.fromEntries(staged),
  };
  atomic(path.join(stage,'manifest.json'),manifest);
  if(fs.existsSync(target))fs.renameSync(target,old);
  fs.renameSync(stage,target);
 }catch(error){
  // Whichever step failed, put the previous backup back and do not leave the half-built stage behind.
  if(fs.existsSync(old)&&!fs.existsSync(target)){try{fs.renameSync(old,target);}catch{}}
  try{fs.rmSync(stage,{recursive:true,force:true});}catch{}
  throw error;
 }
 // With a complete backup in place, the replaced one and anything an earlier failed attempt left here is garbage.
 try{
  for(const name of fs.readdirSync(backupsRoot)){
   if(!/^(?:stage|old)-[0-9a-f-]{36}$/.test(name))continue;
   try{fs.rmSync(path.join(backupsRoot,name),{recursive:true,force:true});}catch{}
  }
 }catch{}
 return target;
}

export function syncFromSource(pluginDir:string,sourceDir:string,dataDir:string):HotSyncResult{
 const {result:check,installedMap,sourceMap}=inspectUpdate(pluginDir,sourceDir);
 if(!check.ok){
  return {ok:false,changedFiles:[],previousHash:check.installedHash,newHash:check.installedHash,error:check.error};
 }
 if(path.resolve(pluginDir).toLowerCase()===path.resolve(check.sourceDir).toLowerCase()){
  return {ok:false,changedFiles:[],previousHash:check.installedHash,newHash:check.installedHash,error:'來源目錄與目前安裝目錄相同，請直接使用熱重啟'};
 }
 // The single backup slot must keep the previous version, not a copy of the current one.
 if(!check.hasChanges){
  return {ok:true,changedFiles:[],previousHash:check.installedHash,newHash:check.installedHash};
 }
 let backupDir:string;
 try{
  backupDir=createBackup(pluginDir,dataDir,installedMap,sourceMap);
 }catch(error){
  return {ok:false,changedFiles:[],previousHash:check.installedHash,newHash:check.installedHash,error:`建立回退備份失敗：${(error as Error).message}`};
 }
 try{
  const retry={ms:LOCK_RETRY_BUDGET_MS};
  for(const rel of [...sourceMap.keys()].sort()){
   if(!isManagedRelativePath(rel)||isProtectedPath(rel))continue;
   if(installedMap.get(rel)===sourceMap.get(rel))continue;
   alignDirCase(pluginDir,rel);
   atomicCopyFile(path.join(check.sourceDir,rel),path.join(pluginDir,rel),retry);
  }
  const leftoverFiles=removeFiles(pluginDir,[...installedMap.keys()].filter(rel=>isManagedRelativePath(rel)&&!sourceMap.has(rel)),sourceMap.keys());
  const writtenMap=collectManagedHashes(pluginDir);
  const mixed=[...sourceMap.keys()].filter(rel=>writtenMap.get(rel)!==sourceMap.get(rel));
  if(mixed.length)throw Error(`來源檔案在同步期間變動：${mixed.slice(0,5).join(', ')}`);
  return {ok:true,changedFiles:check.changedFiles,previousHash:check.installedHash,newHash:hashFromMap(writtenMap),backupDir,
   ...(leftoverFiles.length?{leftoverFiles}:{})};
 }catch(error){
  const rollback=rollbackFromBackup(pluginDir,dataDir);
  return {
   ok:false,
   changedFiles:[],
   previousHash:check.installedHash,
   newHash:rollback.restoredHash??check.installedHash,
   backupDir,
   error:`同步檔案失敗${rollback.ok?'（已還原舊版）':''}：${(error as Error).message}`,
  };
 }
}

export function rollbackFromBackup(pluginDir:string,dataDir:string):HotRollbackResult{
 const dir=backupDirPath(dataDir);
 const manifest=read<BackupManifest|null>(path.join(dir,'manifest.json'),null);
 const files=backupFiles(manifest);
 if(!manifest||!files.length)return {ok:false,error:'找不到可供回退的備份清單'};
 const backup=new Map<string,string>();
 for(const rel of files){
  if(!isManagedRelativePath(rel)||isProtectedPath(rel)){
   return {ok:false,error:`備份清單包含受保護或非法路徑：${rel}`};
  }
  const file=path.join(dir,'files',rel);
  if(!fs.existsSync(file))return {ok:false,error:`備份缺少檔案：${rel}`};
  try{backup.set(normalizeRelPath(rel),sha256File(file));}
  catch(error){return {ok:false,error:`讀取備份失敗：${(error as Error).message}`};}
  const recorded=manifest.hashes?.[rel];
  if(typeof recorded==='string'&&recorded!==backup.get(normalizeRelPath(rel)))return {ok:false,error:`備份檔案已損毀，未變更目前安裝：${rel}`};
 }
 try{
  const currentMap=collectManagedHashes(pluginDir);
  const changedFiles:string[]=[],failed:string[]=[];
  const retry={ms:LOCK_RETRY_BUDGET_MS};
  for(const [rel,hash] of backup){
   if(currentMap.get(rel)===hash)continue;
   try{alignDirCase(pluginDir,rel);atomicCopyFile(path.join(dir,'files',rel),path.join(pluginDir,rel),retry);changedFiles.push(rel);}
   catch(error){failed.push(`${rel}（${(error as NodeJS.ErrnoException).code??'錯誤'}）`);}
  }
  const scope=backupScope(manifest),kept=new Set(Array.isArray(manifest.keptFiles)?manifest.keptFiles:[]);
  const added=[...currentMap.keys()].filter(rel=>isManagedRelativePath(rel)&&inScope(rel,scope)&&!isBridgeSdkFile(rel)&&!backup.has(rel)&&!kept.has(rel));
  const leftoverFiles=removeFiles(pluginDir,added,backup.keys());
  const result={restoredHash:computeBuildHash(pluginDir),changedFiles:[...changedFiles,...added].sort(),...(leftoverFiles.length?{leftoverFiles}:{})};
  if(failed.length)return {ok:false,...result,error:`回退還原不完整，未還原：${failed.join(', ')}`};
  return {ok:true,...result,filesRestored:files.length};
 }catch(error){
  return {ok:false,error:`回退還原失敗：${(error as Error).message}`};
 }
}

export function countPendingReceipts(dataDir:string):number{
 const file=path.join(dataDir,'chat-receipts.json'),raw=read<unknown>(file,undefined);
 // Unreadable is not the same as nothing pending.
 if(!Array.isArray(raw))return fs.existsSync(file)?1:0;
 let count=0;
 for(const row of raw){
  if(row&&typeof row==='object'&&(row as any).status==='pending'&&(row as any).dismissed!==true)count++;
 }
 return count;
}

export function readUpdaterPrefs(dataDir:string):UpdaterPrefs{
 const saved=read<{sourceDir?:unknown}|undefined>(path.join(dataDir,'updater-prefs.json'),undefined);
 if(typeof saved?.sourceDir==='string'&&saved.sourceDir.trim()){
  return {sourceDir:saved.sourceDir.trim()};
 }
 try{
  if(fs.statSync(DEFAULT_SOURCE_DIR).isDirectory())return {sourceDir:DEFAULT_SOURCE_DIR};
 }catch{}
 return {sourceDir:''};
}

export function writeUpdaterPrefs(dataDir:string,prefs:UpdaterPrefs):UpdaterPrefs{
 const normalized={sourceDir:typeof prefs?.sourceDir==='string'?prefs.sourceDir.trim():''};
 atomic(path.join(dataDir,'updater-prefs.json'),normalized);
 return normalized;
}
