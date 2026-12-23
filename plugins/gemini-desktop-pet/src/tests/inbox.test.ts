import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {inboxBatch} from '../io';
import {createTestDirectory} from './scratch';

test('idle inbox scans once and recovers a missing directory', t => {
 const dir=path.join(createTestDirectory(),'inbox');
 assert.deepEqual(inboxBatch(dir),{names:[],more:false});
 fs.writeFileSync(path.join(dir,'pending.json.tmp'),'');
 const listing=t.mock.method(fs,'readdirSync');
 const mkdir=t.mock.method(fs,'mkdirSync');
 assert.deepEqual(inboxBatch(dir),{names:[],more:false});
 assert.equal(listing.mock.callCount(),1);
 assert.equal(mkdir.mock.callCount(),0);
});

test('inbox distinguishes a full batch from a backlog without dropping the next item', () => {
 const dir=createTestDirectory();
 for(let i=0;i<200;i++)fs.writeFileSync(path.join(dir,i+'.json'),'{}');
 assert.equal(inboxBatch(dir).more,false);
 fs.writeFileSync(path.join(dir,'extra.json'),'{}');
 const {names,more}=inboxBatch(dir);
 assert.equal(more,true);
 assert.equal(names.length,200);
 for(const name of names)fs.unlinkSync(path.join(dir,name));
 const last=inboxBatch(dir);
 assert.equal(last.names.length,1);
 assert.equal(last.more,false);
 assert.ok(!names.includes(last.names[0]));
});

test('a batch follows the time its commands were written, not their random file names', () => {
 const dir=createTestDirectory();
 const write=(name:string,value:unknown)=>fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(value));
 write('ffff',{op:'configure',payload:{size:120},at:1000});
 write('0000',{op:'configure',payload:{size:180},at:1001});
 assert.deepEqual(inboxBatch(dir).names,['ffff.json','0000.json']);
 write('aaaa',{op:'configure',at:1001});
 assert.deepEqual(inboxBatch(dir).names,['ffff.json','0000.json','aaaa.json']);
});

test('events without a usable time keep their place in the batch', t => {
 const dir=createTestDirectory();
 fs.writeFileSync(path.join(dir,'a.json'),'{"at":30}');
 fs.writeFileSync(path.join(dir,'b.json'),'{"event":"quit"}');
 fs.writeFileSync(path.join(dir,'c.json'),'{"at":10}');
 fs.writeFileSync(path.join(dir,'d.json'),'{broken');
 fs.writeFileSync(path.join(dir,'e.json'),'{"at":"20"}');
 fs.writeFileSync(path.join(dir,'f.json'),'{"at":20}');
 t.mock.method(fs,'readdirSync',()=>['a.json','b.json','c.json','d.json','e.json','f.json']);
 assert.deepEqual(inboxBatch(dir),{names:['c.json','b.json','f.json','d.json','e.json','a.json'],more:false});
});
