import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createTestDirectory} from './scratch';
const dir=createTestDirectory();process.env.GEMINI_PET_DATA=path.join(dir,'data');
const {characterAssetPath,characters,importCharacter,selectedCharacter}=require('../characters') as typeof import('../characters');
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
test('built-in and imported data packs load with dynamic actions, duplicates do not overwrite',()=>{
 const built=characters()[0];
 assert.equal(built.manifest.id,'gemini-purple');
 const input=path.join(dir,'input');
 const images=built.manifest.atlases??[{image:built.manifest.image}];
 for(const [index,image] of images.entries()){
  const target=path.join(input,image.image);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.copyFileSync(built.imagePaths[index],target);
 }
 const m={...built.manifest,id:'test-custom-role',name:'資料角色',actions:{...built.manifest.actions,dance:{frames:[0,1],fps:5,loop:false}}};
 const f=path.join(input,'character.json');
 fs.writeFileSync(f,JSON.stringify(m));
 const added=importCharacter(f);
 assert.ok(added.manifest.actions.dance);
 assert.equal(characters().length,2);
 assert.throws(()=>importCharacter(f));
 fs.writeFileSync(path.join(process.env.GEMINI_PET_DATA!,'state.json'),JSON.stringify({settings:{character:m.id}}));
 assert.equal(selectedCharacter().manifest.id,m.id);
});
test('atlas requests remain scoped to their original pack after character selection changes',()=>{
 const built=characters()[0],fixturePath=path.join(dir,'different-atlas.png');
 const selected={manifest:{...built.manifest,id:'new-character'},imagePath:fixturePath,imagePaths:[fixturePath]};
 const catalog=new Map([[built.manifest.id,built],[selected.manifest.id,selected]]);
 const uri=(id:string,atlas=0)=>new URL(`pet-asset://current/atlas/${atlas}?character=${id}`);
 const oldPath=characterAssetPath(catalog,uri('gemini-purple'));
 assert.equal(oldPath,built.imagePaths[0]);
 assert.equal(characterAssetPath(catalog,uri(selected.manifest.id)),selected.imagePaths[0]);
 assert.notEqual(oldPath,selected.imagePaths[0]);
 assert.equal(characterAssetPath(catalog,uri('not-registered')),undefined);
 assert.equal(characterAssetPath(catalog,uri('gemini-purple',500)),undefined);
});

test('invalid legacy imports leave no assets and valid imports at the same timestamp stay separate',context=>{
 const input=path.join(dir,'legacy');
 fs.mkdirSync(input);
 const file=path.join(input,'character.json');
 const catalog=path.join(process.env.GEMINI_PET_DATA!,'characters');
 const entries=()=>fs.existsSync(catalog)?fs.readdirSync(catalog).sort():[];
 const previous=entries();
 const original={version:1,layout:{columns:1,rows:1,cell:[1,1]},states:{idle:[1]}};
 fs.writeFileSync(path.join(input,'atlas.png'),pixel);
 fs.writeFileSync(file,JSON.stringify(original));
 assert.throws(()=>importCharacter(file),/角色動作不合法/);
 assert.deepEqual(entries(),previous);
 original.states.idle=[0];
 fs.writeFileSync(file,JSON.stringify(original));
 context.mock.method(Date,'now',()=>1700000000000);
 const first=importCharacter(file),second=importCharacter(file);
 assert.notEqual(first.manifest.id,second.manifest.id);
 for(const imported of [first,second])assert.ok(fs.existsSync(imported.imagePath));
});

test('a failed image copy cleans the unfinished pack and allows retrying the same ID',context=>{
 const input=path.join(dir,'retry-pack'),file=path.join(input,'character.json');
 const images=['assets/idle.png','assets/wave.png'];
 fs.mkdirSync(path.join(input,'assets'),{recursive:true});
 for(const image of images)fs.writeFileSync(path.join(input,image),pixel);
 const manifest={apiVersion:2,id:'retry-character',name:'Retry',image:images[0],anchor:[0.5,1],hitbox:[0,0,1,1],
  columns:1,rows:1,cellWidth:1,cellHeight:1,atlases:images.map(image=>({image,width:1,height:1})),
  frameSources:images.map((_,atlas)=>({atlas,rect:[0,0,1,1]})),fallback:'idle',actions:{idle:{frames:[0,1],fps:1,loop:true}}};
 fs.writeFileSync(file,JSON.stringify(manifest));
 const catalog=path.join(process.env.GEMINI_PET_DATA!,'characters');
 const entries=()=>fs.existsSync(catalog)?fs.readdirSync(catalog).sort():[];
 const previous=entries();
 const copy=fs.copyFileSync;
 let copies=0;
 const mock=context.mock.method(fs,'copyFileSync',(...args:Parameters<typeof copy>)=>{
  if(++copies===2)throw Error('copy interrupted');
  copy(...args);
 });
 assert.throws(()=>importCharacter(file),/copy interrupted/);
 mock.mock.restore();
 assert.deepEqual(entries(),previous);
 assert.equal(importCharacter(file).manifest.id,manifest.id);
});
