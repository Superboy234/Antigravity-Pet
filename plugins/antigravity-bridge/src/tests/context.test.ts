import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ContextStore} from '../context';
import {OUTSIDE_PROJECT} from '../projects';
import {createTestDirectory} from './scratch';

const local={projectId:OUTSIDE_PROJECT,workspaceUris:[],cascadeConfig:{}};

test('a short clip padded to WebM is attached as WebM or rejected before it can be queued',async()=>{
 const data=createTestDirectory(),file=path.join(data,'short clip.MP4');
 fs.writeFileSync(file,'isolated');
 // Stands in for prepareVideoAttachment, whose sub-second branch returns WebM. No media tool runs.
 let padded=true;
 const store=new ContextStore({configured:false,call:async()=>({}) as any},undefined,async(_bytes,extension)=>({
  mimeType:padded?'video/webm':'video/'+extension,durationSeconds:1,inlineData:'eA==',thumbnail:'eA==',
 }));
 const send=(id:string,extensions:string[])=>store.prepare('peer',[id],extensions,new Set(['context.file']),local,false,true);
 const outcome=await store.attach('peer','file',file,['mp4']).then(
  item=>send(item.id,['mp4']).then(()=>'sendable',error=>'send:'+error.message),error=>'attach:'+error.message);
 assert.equal(outcome,'attach:media-type-unverified');

 const clip=await store.attach('peer','file',file,['mp4','webm']);
 assert.equal(clip.label,'short clip.MP4');
 const [{mediaId,...media}]=(await send(clip.id,['webm'])).media;
 assert.ok(mediaId);
 assert.deepEqual(media,{mimeType:'video/webm',durationSeconds:1,inlineData:'eA==',thumbnail:'eA==',
  displayName:'short_clip.webm',description:'short clip.MP4'});

 padded=false;
 const whole=await store.attach('peer','file',file,['mp4']);
 assert.equal((await send(whole.id,['mp4'])).media[0].displayName,'short_clip.MP4');
});
