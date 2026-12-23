import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {read,DATA,atomic} from './io';
import {Character,validateCharacter} from './core';
import {atlasImages} from './character-render';
export interface CharacterPack{manifest:Character;imagePath:string;imagePaths:string[];}
const ROOT=path.resolve(__dirname,'..');
export function characterAssetPath(catalog:ReadonlyMap<string,CharacterPack>,url:URL){
 const atlas=/^\/atlas\/(\d+)$/.exec(url.pathname);
 const id=url.searchParams.get('character');
 if(url.protocol!=='pet-asset:'||url.hostname!=='current'||!atlas||!id)return;
 return catalog.get(id)?.imagePaths[Number(atlas[1])];
}
function imageFile(base:string,image:string){
 // The asset handler compares with the native realpath, which also restores the casing on disk.
 const file=fs.realpathSync.native(path.resolve(base,image));
 const relative=path.relative(fs.realpathSync.native(base),file);
 const stat=fs.statSync(file);
 if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||!stat.isFile()||stat.size>20*1024*1024)
  throw Error('角色資產超出目錄或過大');
 return file;
}
/** Dimensions from the first bytes of a PNG or WebP, or undefined for anything else. */
function imageSize(file:string){
 const b=Buffer.alloc(30),fd=fs.openSync(file,'r');
 try{fs.readSync(fd,b,0,30,0);}finally{fs.closeSync(fd);}
 if(b.readUInt32BE(0)===0x89504e47&&b.toString('latin1',12,16)==='IHDR')return {width:b.readUInt32BE(16),height:b.readUInt32BE(20)};
 if(b.toString('latin1',0,4)!=='RIFF'||b.toString('latin1',8,12)!=='WEBP')return;
 const kind=b.toString('latin1',12,16);
 if(kind==='VP8X')return {width:b.readUIntLE(24,3)+1,height:b.readUIntLE(27,3)+1};
 if(kind==='VP8L'&&b[20]===0x2f){const bits=b.readUInt32LE(21);return {width:(bits&0x3fff)+1,height:(bits>>>14&0x3fff)+1};}
 if(kind==='VP8 '&&b.readUIntBE(23,3)===0x9d012a)return {width:b.readUInt16LE(26)&0x3fff,height:b.readUInt16LE(28)&0x3fff};
}
/** All atlases of a character are decoded at once. Only an import is strict: a pack already in use must not vanish. */
function checkImages(manifest:Character,files:string[],importing=false){
 let decoded=0;
 for(const [index,file] of files.entries()){
  const size=imageSize(file),declared=manifest.apiVersion===2?manifest.atlases![index]:undefined;
  if(!size){if(importing)throw Error('角色圖檔格式不合法');continue;}
  if(size.width<1||size.height<1||size.width>8192||size.height>8192)throw Error('圖集像素尺寸過大');
  if(importing&&declared&&(size.width<declared.width||size.height<declared.height))throw Error('角色圖集小於宣告尺寸');
  decoded+=size.width*size.height*4;
 }
 if(decoded>512*1024*1024)throw Error('角色圖集總尺寸過大');
}
function pack(base:string,manifestPath=path.join(base,'character.json')):CharacterPack{
 const manifest=read<Character>(manifestPath,{} as Character);
 validateCharacter(manifest);
 const imagePaths=atlasImages(manifest).map(image=>imageFile(base,image));
 checkImages(manifest,imagePaths);
 return {manifest,imagePath:imagePaths[0],imagePaths};
}
export function characters():CharacterPack[]{const built=pack(ROOT,path.join(ROOT,'assets/character.json'));const result=[built];const dir=path.join(DATA,'characters');if(fs.existsSync(dir))for(const name of fs.readdirSync(dir)){if(!/^[a-z0-9-]+$/.test(name))continue;try{const p=pack(path.join(dir,name));if(p.manifest.id!==built.manifest.id&&!result.some(x=>x.manifest.id===p.manifest.id))result.push(p);}catch{}}return result;}
export function selectedCharacter():CharacterPack{const list=characters(),state=read<any>(path.join(DATA,'state.json'),{});return list.find(p=>p.manifest.id===state.settings?.character)??list[0];}
export function importCharacter(file:string):CharacterPack{
 if(fs.statSync(file).size>131072)throw Error('角色 manifest 過大');
 const obj=read<any>(file,{}),base=path.dirname(file);
 const legacy=obj.version===1&&obj.layout&&obj.states;
 let manifest:Character=obj;
 if(legacy){
  const actions:Character['actions']={};
  for(const [id,frames] of Object.entries(obj.states))
   actions[id]={frames:frames as number[],fps:Math.min(30,obj.animation?.fps||5),loop:true};
  manifest={apiVersion:1,id:'imported-'+randomUUID(),name:'匯入姿態角色',image:'assets/atlas.png',
   columns:obj.layout.columns,rows:obj.layout.rows,cellWidth:obj.layout.cell?.[0],cellHeight:obj.layout.cell?.[1],
   anchor:[.5,1],hitbox:[0,0,1,1],fallback:'idle',actions};
 }
 validateCharacter(manifest);
 const catalog=path.join(DATA,'characters'),dest=path.join(catalog,manifest.id);
 if(fs.existsSync(dest)||manifest.id==='gemini-purple')throw Error('相同角色 ID 已存在；請使用新 ID，未覆寫');
 const images=atlasImages(manifest);
 const sources=images.map(image=>imageFile(base,legacy?obj.image||'atlas.png':image));
 checkImages(manifest,sources,true);
 fs.mkdirSync(catalog,{recursive:true});
 const stage=fs.mkdtempSync(path.join(catalog,'.import-'));
 try{
  for(const [index,image] of images.entries()){
   const target=path.join(stage,image);
   fs.mkdirSync(path.dirname(target),{recursive:true});
   fs.copyFileSync(sources[index],target);
  }
  atomic(path.join(stage,'character.json'),manifest);
  fs.renameSync(stage,dest);
 }catch(error){
  fs.rmSync(stage,{recursive:true,force:true});
  throw error;
 }
 const imagePaths=images.map(image=>imageFile(dest,image));
 return {manifest,imagePath:imagePaths[0],imagePaths};
}
