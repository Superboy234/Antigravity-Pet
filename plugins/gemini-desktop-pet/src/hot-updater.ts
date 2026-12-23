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
] as const;

const MANAGED_EXACT_FILES=new Set([
 'plugin.json',
 'package.json',
 'assets/app-avatar.png',
 'assets/app-avatar-64.png',
 'assets/app-icon.ico',
 'platform/win/dcomp-underlay.cs',
 'platform/win/dcomp-underlay.exe',
]);
// dist loads the bridge SDK from here, so the two have to change together. The build generates this directory and git
// ignores it: a source tree or an older backup may lack it, hence these files are replaced but never deleted.
const BRIDGE_SDK_DIR='pet/bridge-sdk';
const MANAGED_ROOT_DIRS=['dist','ui','src',BRIDGE_SDK_DIR] as const;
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
 error?:string;
}

export interface HotRollbackResult {
 ok:boolean;
 restoredHash?:string;
 filesRestored?:number;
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

export function isManagedRelativePath(relPath:string):boolean{
 const norm=normalizeRelPath(relPath);
 if(isProtectedPath(norm))return false;
 if(MANAGED_EXACT_FILES.has(norm))return true;
 return MANAGED_ROOT_DIRS.some(dir=>norm.startsWith(dir+'/'));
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

export function collectManagedHashes(rootDir:string):Map<string,string>{
 const hashes=new Map<string,string>();
 if(!rootDir)return hashes;
 try{if(!fs.statSync(rootDir).isDirectory())return hashes;}catch{return hashes;}
 for(const file of [...MANAGED_EXACT_FILES].sort()){
  const abs=path.join(rootDir,file);
  try{
   const stat=fs.lstatSync(abs);
   if(stat.isFile()&&!stat.isSymbolicLink())hashes.set(file,sha256File(abs));
  }catch{}
 }
 for(const dir of MANAGED_ROOT_DIRS){
  walkManagedDir(rootDir,dir,hashes);
 }
 return hashes;
}

function isBridgeSdkFile(rel:string):boolean{
 return rel.startsWith(BRIDGE_SDK_DIR+'/');
}

/** What the managed files will be after an update: the source, plus the installed SDK files it does not provide. */
function collectSourceHashes(sourceDir:string,installedMap:Map<string,string>):Map<string,string>{
 const hashes=collectManagedHashes(sourceDir);
 for(const [rel,hash] of installedMap){
  if(isBridgeSdkFile(rel)&&!hashes.has(rel))hashes.set(rel,hash);
 }
 return hashes;
}

export function hashFromMap(hashes:Map<string,string>):string{
 if(!hashes.size)return '000000000000';
 const h=createHash('sha256');
 for(const rel of [...hashes.keys()].sort()){
  h.update(rel);
  h.update('\0');
  h.update(hashes.get(rel)!);
  h.update('\n');
 }
 return h.digest('hex').slice(0,12);
}

export function computeBuildHash(rootDir:string):string{
 return hashFromMap(collectManagedHashes(rootDir));
}

export function readPluginVersion(pluginDir:string):string{
 const manifest=read<{version?:unknown}>(path.join(pluginDir,'plugin.json'),{});
 return typeof manifest?.version==='string'&&manifest.version.trim()?manifest.version.trim():'0.0.0';
}

export function checkUpdate(pluginDir:string,sourceDir:string):HotUpdateCheckResult{
 const trimmed=typeof sourceDir==='string'?sourceDir.trim():'';
 const installedMap=collectManagedHashes(pluginDir);
 const installedHash=hashFromMap(installedMap);
 if(!trimmed){
  return {ok:false,sourceDir:'',installedHash,sourceHash:'',changedFiles:[],hasChanges:false,error:'尚未設定來源更新目錄'};
 }
 try{
  if(!fs.statSync(trimmed).isDirectory()){
   return {ok:false,sourceDir:trimmed,installedHash,sourceHash:'',changedFiles:[],hasChanges:false,error:'來源路徑不是有效目錄'};
  }
 }catch{
  return {ok:false,sourceDir:trimmed,installedHash,sourceHash:'',changedFiles:[],hasChanges:false,error:'來源更新目錄不存在'};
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
 if(missing.length){
  return {ok:false,sourceDir:trimmed,installedHash,sourceHash:'',changedFiles:[],hasChanges:false,error:`來源目錄缺少必要建置檔：${missing.join(', ')}`};
 }
 const sourceMap=collectSourceHashes(trimmed,installedMap);
 const sourceHash=hashFromMap(sourceMap);
 const allKeys=new Set<string>([...installedMap.keys(),...sourceMap.keys()]);
 const changedFiles=[...allKeys].filter(rel=>installedMap.get(rel)!==sourceMap.get(rel)).sort();
 return {
  ok:true,
  sourceDir:trimmed,
  installedHash,
  sourceHash,
  changedFiles,
  hasChanges:changedFiles.length>0,
 };
}

function atomicCopyFile(src:string,dest:string){
 fs.mkdirSync(path.dirname(dest),{recursive:true});
 const tmp=`${dest}.${randomUUID()}.tmp`;
 fs.copyFileSync(src,tmp);
 try{
  fs.renameSync(tmp,dest);
 }catch(error){
  try{fs.unlinkSync(tmp);}catch{}
  throw error;
 }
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

function backupDirPath(dataDir:string){
 return path.join(dataDir,'hot-backups','prev');
}

export function hasRollbackBackup(dataDir:string):boolean{
 const dir=backupDirPath(dataDir);
 const manifest=read<BackupManifest|null>(path.join(dir,'manifest.json'),null);
 if(!manifest||!Array.isArray(manifest.files)||!manifest.files.length)return false;
 return manifest.files.every(rel=>isManagedRelativePath(rel)&&fs.existsSync(path.join(dir,'files',rel)));
}

function createBackup(pluginDir:string,dataDir:string,installedMap:Map<string,string>):string{
 const backupsRoot=path.join(dataDir,'hot-backups');
 fs.mkdirSync(backupsRoot,{recursive:true});
 const stage=path.join(backupsRoot,`stage-${randomUUID()}`);
 const target=backupDirPath(dataDir);
 const old=path.join(backupsRoot,`old-${randomUUID()}`);
 try{
  const stageFiles=path.join(stage,'files');
  fs.mkdirSync(stageFiles,{recursive:true});
  const files=[...installedMap.keys()].filter(isManagedRelativePath).sort();
  const hashes:Record<string,string>={};
  for(const rel of files){
   const src=path.join(pluginDir,rel);
   const dest=path.join(stageFiles,rel);
   fs.mkdirSync(path.dirname(dest),{recursive:true});
   fs.copyFileSync(src,dest);
   hashes[rel]=installedMap.get(rel)!;
  }
  const manifest:BackupManifest={
   version:readPluginVersion(pluginDir),
   buildHash:hashFromMap(installedMap),
   backedUpAt:Date.now(),
   files,
   hashes,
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
 const check=checkUpdate(pluginDir,sourceDir);
 if(!check.ok){
  return {ok:false,changedFiles:[],previousHash:check.installedHash,newHash:check.installedHash,error:check.error};
 }
 if(path.resolve(pluginDir).toLowerCase()===path.resolve(check.sourceDir).toLowerCase()){
  return {ok:false,changedFiles:[],previousHash:check.installedHash,newHash:check.installedHash,error:'來源目錄與目前安裝目錄相同，請直接使用熱重啟'};
 }
 // Nothing to copy: keep hot-backups/prev as it is, or "roll back" would restore this same build.
 if(!check.hasChanges){
  return {ok:true,changedFiles:[],previousHash:check.installedHash,newHash:check.installedHash};
 }
 const installedMap=collectManagedHashes(pluginDir);
 const sourceMap=collectSourceHashes(check.sourceDir,installedMap);
 let backupDir:string;
 try{
  backupDir=createBackup(pluginDir,dataDir,installedMap);
 }catch(error){
  return {ok:false,changedFiles:[],previousHash:check.installedHash,newHash:check.installedHash,error:`建立回退備份失敗：${(error as Error).message}`};
 }
 try{
  for(const rel of [...sourceMap.keys()].sort()){
   if(!isManagedRelativePath(rel)||isProtectedPath(rel))continue;
   if(installedMap.get(rel)===sourceMap.get(rel))continue;
   atomicCopyFile(path.join(check.sourceDir,rel),path.join(pluginDir,rel));
  }
  const sourceByLower=new Map([...sourceMap.keys()].map(rel=>[rel.toLowerCase(),rel] as const));
  for(const rel of installedMap.keys()){
   if(!isManagedRelativePath(rel)||isProtectedPath(rel))continue;
   if(!sourceMap.has(rel)&&!isCaseAlias(pluginDir,rel,sourceByLower.get(rel.toLowerCase()))){
    try{fs.unlinkSync(path.join(pluginDir,rel));}catch{}
   }
  }
  const newHash=computeBuildHash(pluginDir);
  return {ok:true,changedFiles:check.changedFiles,previousHash:check.installedHash,newHash,backupDir};
 }catch(error){
  const rollback=rollbackFromBackup(pluginDir,dataDir);
  return {
   ok:false,
   changedFiles:[],
   previousHash:check.installedHash,
   newHash:rollback.restoredHash??computeBuildHash(pluginDir),
   backupDir,
   error:`同步檔案失敗${rollback.ok?'（已還原舊版）':''}：${(error as Error).message}`,
  };
 }
}

export function rollbackFromBackup(pluginDir:string,dataDir:string):HotRollbackResult{
 const dir=backupDirPath(dataDir);
 const manifest=read<BackupManifest|null>(path.join(dir,'manifest.json'),null);
 if(!manifest||!Array.isArray(manifest.files)||!manifest.files.length){
  return {ok:false,error:'找不到可供回退的備份清單'};
 }
 for(const rel of manifest.files){
  if(!isManagedRelativePath(rel)||isProtectedPath(rel)){
   return {ok:false,error:`備份清單包含受保護或非法路徑：${rel}`};
  }
  if(!fs.existsSync(path.join(dir,'files',rel))){
   return {ok:false,error:`備份缺少檔案：${rel}`};
  }
 }
 try{
  const currentMap=collectManagedHashes(pluginDir);
  const keep=new Set(manifest.files.map(normalizeRelPath));
  for(const rel of manifest.files){
   const norm=normalizeRelPath(rel);
   const saved=path.join(dir,'files',norm);
   // A file that is already identical is left alone: replacing it gains nothing and fails while it is in
   // use (the dcomp helper .exe), which would abort the restore with the rest of the files still new.
   if(currentMap.get(norm)===sha256File(saved))continue;
   atomicCopyFile(saved,path.join(pluginDir,norm));
  }
  const keepByLower=new Map([...keep].map(rel=>[rel.toLowerCase(),rel] as const));
  for(const rel of currentMap.keys()){
   if(!isManagedRelativePath(rel)||isProtectedPath(rel)||isBridgeSdkFile(rel))continue;
   if(!keep.has(rel)&&!isCaseAlias(pluginDir,rel,keepByLower.get(rel.toLowerCase()))){
    try{fs.unlinkSync(path.join(pluginDir,rel));}catch{}
   }
  }
  return {ok:true,restoredHash:computeBuildHash(pluginDir),filesRestored:manifest.files.length};
 }catch(error){
  return {ok:false,error:`回退還原失敗：${(error as Error).message}`};
 }
}

export function countPendingReceipts(dataDir:string):number{
 const raw=read<unknown>(path.join(dataDir,'chat-receipts.json'),[]);
 if(!Array.isArray(raw))return 0;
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
