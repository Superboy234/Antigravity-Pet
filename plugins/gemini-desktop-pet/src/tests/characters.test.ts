import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';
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

test('oversized, undersized and unreadable images are refused before anything is copied',()=>{
 const input=path.join(dir,'large-pack'),file=path.join(input,'character.json'),image=path.join(input,'assets/a.png');
 fs.mkdirSync(path.dirname(image),{recursive:true});
 const png=(width:number,height:number)=>{const bytes=Buffer.from(pixel);bytes.writeUInt32BE(width,16);bytes.writeUInt32BE(height,20);return bytes;};
 const webp=(kind:string,body:number[])=>Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'+kind+'\0\0\0\0','latin1'),Buffer.from(body)]);
 const write=(id:string,atlases:number,bytes:Buffer,size=1)=>{
  fs.writeFileSync(image,bytes);
  fs.writeFileSync(file,JSON.stringify({apiVersion:2,id,name:'Large',image:'assets/a.png',anchor:[0.5,1],hitbox:[0,0,1,1],columns:1,rows:1,cellWidth:1,cellHeight:1,
   atlases:Array.from({length:atlases},()=>({image:'assets/a.png',width:size,height:size})),frameSources:[{atlas:0,rect:[0,0,1,1]}],fallback:'idle',actions:{idle:{frames:[0],fps:1,loop:true}}}));
 };
 const catalog=path.join(process.env.GEMINI_PET_DATA!,'characters');
 const entries=()=>fs.existsSync(catalog)?fs.readdirSync(catalog).sort():[];
 const previous=entries();
 write('too-wide',1,png(30000,30000));assert.throws(()=>importCharacter(file),/像素尺寸過大/);
 write('too-many',3,png(8192,8192));assert.throws(()=>importCharacter(file),/總尺寸過大/);
 write('too-small',1,png(1,1),2);assert.throws(()=>importCharacter(file),/小於宣告尺寸/);
 write('not-an-image',1,Buffer.from('hello'));assert.throws(()=>importCharacter(file),/格式不合法/);
 write('wide-webp',1,webp('VP8X',[0,0,0,0,0x00,0x20,0,0,0,0]));assert.throws(()=>importCharacter(file),/像素尺寸過大/);
 write('wide-lossless',1,webp('VP8L',[0x2f,0x00,0x20,0,0,0,0,0,0,0]));assert.throws(()=>importCharacter(file),/像素尺寸過大/);
 write('wide-lossy',1,webp('VP8 ',[0,0,0,0x9d,0x01,0x2a,0x01,0x20,1,0]));assert.throws(()=>importCharacter(file),/像素尺寸過大/);
 assert.deepEqual(entries(),previous);
 write('fitting-webp',1,webp('VP8X',[0,0,0,0,1,0,0,1,0,0]),2);assert.equal(importCharacter(file).manifest.id,'fitting-webp');
 assert.ok(characters().some(p=>p.manifest.id==='fitting-webp'));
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

test('asset paths match the native realpath for differently cased and linked packs',async()=>{
 const real=path.join(dir,'Cased-Data','characters','cased-pack');
 fs.mkdirSync(path.join(real,'assets'),{recursive:true});
 fs.writeFileSync(path.join(real,'assets','one.png'),pixel);
 const manifest={apiVersion:1,id:'cased-pack',name:'Cased',image:'assets/one.png',columns:1,rows:1,cellWidth:1,cellHeight:1,
  anchor:[0.5,1],hitbox:[0,0,1,1],fallback:'idle',actions:{idle:{frames:[0],fps:1,loop:true}}};
 const file=path.join(real,'character.json');fs.writeFileSync(file,JSON.stringify(manifest));
 const linked=path.join(dir,'linked-data');fs.symlinkSync(path.join(dir,'Cased-Data'),linked,'junction');
 const roots=process.platform==='win32'?[path.join(dir,'cased-data'),linked]:[linked];
 for(const [index,root] of roots.entries()){
  const script=`const c=require(${JSON.stringify(path.join(__dirname,'../characters.js'))});`+
   `const m=JSON.parse(require('fs').readFileSync(process.argv[1]));m.id='import-${index}';require('fs').writeFileSync(process.argv[1],JSON.stringify(m));`+
   `const added=c.importCharacter(process.argv[1]);const listed=c.characters().filter(p=>p.manifest.id!=='gemini-purple').flatMap(p=>p.imagePaths);`+
   `console.log(JSON.stringify([...added.imagePaths,...listed]))`;
  const source=path.join(dir,'cased-source-'+index);fs.cpSync(real,source,{recursive:true});
  const out=execFileSync(process.execPath,['-e',script,path.join(source,'character.json')],{env:{...process.env,GEMINI_PET_DATA:root},encoding:'utf8'});
  const images=JSON.parse(out) as string[];assert.ok(images.length>=3);
  for(const image of images)assert.equal(image,await fs.promises.realpath(image));
 }
});
