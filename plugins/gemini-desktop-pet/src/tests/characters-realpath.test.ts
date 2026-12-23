import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createTestDirectory} from './scratch';
const dir=fs.realpathSync.native(createTestDirectory());
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const images=['assets/idle.png','assets/wave.png'];
// DATA is fixed when io.ts loads: reload it for each spelling of the data directory.
function load(data:string){
 process.env.GEMINI_PET_DATA=data;
 for(const name of ['../characters','../io'])delete require.cache[require.resolve(name)];
 return require('../characters') as typeof import('../characters');
}
// main.ts serves an atlas only when the catalog path equals its own native realpath.
async function assertServable(data:string,id:string){
 const {characterAssetPath,characters,importCharacter}=load(data);
 const input=path.join(dir,'input-'+id),file=path.join(input,'character.json');
 fs.mkdirSync(path.join(input,'assets'),{recursive:true});
 for(const image of images)fs.writeFileSync(path.join(input,image),pixel);
 fs.writeFileSync(file,JSON.stringify({apiVersion:2,id,name:id,image:images[0],anchor:[0.5,1],hitbox:[0,0,1,1],
  columns:1,rows:1,cellWidth:1,cellHeight:1,atlases:images.map(image=>({image,width:1,height:1})),
  frameSources:images.map((_,atlas)=>({atlas,rect:[0,0,1,1]})),fallback:'idle',actions:{idle:{frames:[0,1],fps:1,loop:true}}}));
 const imported=importCharacter(file),restarted=characters().find(pack=>pack.manifest.id===id);
 assert.ok(restarted);
 for(const pack of [imported,restarted])for(const index of images.keys()){
  const served=characterAssetPath(new Map([[id,pack]]),new URL(`pet-asset://current/atlas/${index}?character=${id}`))!;
  assert.equal(await fs.promises.realpath(served),served);
 }
 assert.equal(imported.imagePath,imported.imagePaths[0]);
 assert.deepEqual(imported.imagePaths,restarted.imagePaths);
}
test('a freshly imported pack is servable when the data directory is reached through a junction',async()=>{
 fs.mkdirSync(path.join(dir,'real'));
 fs.symlinkSync(path.join(dir,'real'),path.join(dir,'link'),'junction');
 const data=path.join(dir,'link','data');
 await assertServable(data,'junction-character');
 assert.equal(await fs.promises.realpath(data),path.join(dir,'real','data'));
});
test('imported and reloaded packs are servable when the data directory is spelled in another letter case',async()=>{
 const real=path.join(dir,'cased','data');
 fs.mkdirSync(real,{recursive:true});
 const data=[...real].map(ch=>ch===ch.toLowerCase()?ch.toUpperCase():ch.toLowerCase()).join('');
 assert.notEqual(data,real);
 assert.equal(await fs.promises.realpath(data),real);
 await assertServable(data,'cased-character');
});
