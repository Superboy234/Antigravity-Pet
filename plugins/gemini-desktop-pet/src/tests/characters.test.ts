import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createTestDirectory} from './scratch';
const dir=createTestDirectory();process.env.GEMINI_PET_DATA=path.join(dir,'data');
const {characterAssetPath,characters,importCharacter,selectedCharacter}=require('../characters') as typeof import('../characters');
test('built-in and imported data packs load with dynamic actions, duplicates do not overwrite',()=>{const built=characters()[0];assert.equal(built.manifest.id,'gemini-purple');const input=path.join(dir,'input');fs.mkdirSync(path.join(input,'assets'),{recursive:true});for(const image of built.manifest.atlases??[{image:built.manifest.image}]){const target=path.join(input,image.image);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(process.cwd(),image.image),target);}const m={...built.manifest,id:'test-custom-role',name:'資料角色',actions:{...built.manifest.actions,dance:{frames:[0,1],fps:5,loop:false}}};const f=path.join(input,'character.json');fs.writeFileSync(f,JSON.stringify(m));const added=importCharacter(f);assert.ok(added.manifest.actions.dance);assert.equal(characters().length,2);assert.throws(()=>importCharacter(f));fs.writeFileSync(path.join(process.env.GEMINI_PET_DATA!,'state.json'),JSON.stringify({settings:{character:m.id}}));assert.equal(selectedCharacter().manifest.id,m.id);});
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
