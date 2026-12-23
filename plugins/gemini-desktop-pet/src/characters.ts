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
 // The asset server only serves a path equal to its native realpath, which also fixes letter case.
 const file=fs.realpathSync.native(path.resolve(base,image));
 const relative=path.relative(fs.realpathSync.native(base),file);
 const stat=fs.statSync(file);
 if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||!stat.isFile()||stat.size>20*1024*1024)
  throw Error('角色資產超出目錄或過大');
 return file;
}
function pack(base:string,manifestPath=path.join(base,'character.json')):CharacterPack{
 const manifest=read<Character>(manifestPath,{} as Character);
 validateCharacter(manifest);
 const imagePaths=atlasImages(manifest).map(image=>imageFile(base,image));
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
