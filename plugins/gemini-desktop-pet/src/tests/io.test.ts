import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {atomic} from '../io';
import {createTestDirectory} from './scratch';

test('atomic removes its temporary file when the rename fails', () => {
 const dir=createTestDirectory();
 const target=path.join(dir,'state.json');
 // A non-empty directory can never be replaced by a file, so the rename must fail.
 fs.mkdirSync(target);fs.writeFileSync(path.join(target,'occupied'),'');
 assert.throws(()=>atomic(target,{a:1}),{syscall:'rename'});
 assert.deepEqual(fs.readdirSync(dir),['state.json']);
 assert.deepEqual(fs.readdirSync(target),['occupied']);
});

test('atomic removes a partially written temporary file when the write fails', t => {
 const dir=createTestDirectory();
 const target=path.join(dir,'state.json');
 fs.writeFileSync(target,'{"kept":true}');
 const write=fs.writeFileSync;
 t.mock.method(fs,'writeFileSync',(file:fs.PathOrFileDescriptor)=>{
  write(file,'{"a"');
  throw Object.assign(Error('ENOSPC: no space left on device, write'),{code:'ENOSPC'});
 });
 assert.throws(()=>atomic(target,{a:1}),{code:'ENOSPC'});
 assert.deepEqual(fs.readdirSync(dir),['state.json']);
 assert.equal(fs.readFileSync(target,'utf8'),'{"kept":true}');
});
