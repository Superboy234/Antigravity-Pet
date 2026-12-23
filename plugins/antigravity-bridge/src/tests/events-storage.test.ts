import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {privateDirectory,systemTool} from '../storage';

test('system tools resolve to an absolute System32 path even without a usable SystemRoot',()=>{
 assert.equal(systemTool('whoami.exe','D:\\Win'),path.join('D:\\Win','System32','whoami.exe'));
 for(const root of ['','Windows','\\Windows','%SystemRoot%'])assert.equal(systemTool('whoami.exe',root),path.join('C:\\Windows','System32','whoami.exe'));
});

test('securing the data directory ignores whoami and icacls planted earlier in PATH',{skip:process.platform!=='win32'},()=>{
 const decoys=createTestDirectory(),dir=path.join(createTestDirectory(),'data'),saved=process.env.PATH;
 // where.exe rejects both argument lists, as GNU whoami does with /user.
 for(const name of ['whoami.exe','icacls.exe'])fs.copyFileSync(systemTool('where.exe'),path.join(decoys,name));
 try{process.env.PATH=decoys+path.delimiter+saved;privateDirectory(dir);}finally{process.env.PATH=saved;}
 fs.writeFileSync(path.join(dir,'probe'),'ok');assert.equal(fs.readFileSync(path.join(dir,'probe'),'utf8'),'ok');
});
