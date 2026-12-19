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
