import {createTestDirectory} from './scratch';
import test,{type TestContext} from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';
import childProcess from 'node:child_process';
import {privateDirectory,systemTool} from '../storage';

// whoami.exe and icacls.exe are replaced for every case, so no result depends
// on the account or the ACLs of the machine that runs the suite.
function lockDown(t:TestContext,identity:string,grants:string[][]=[]){
 const dir=path.join(createTestDirectory('storage-'),'data');
 const run=t.mock.method(childProcess,'execFileSync',(file:string,args:string[])=>{
  if(file===systemTool('whoami.exe')){assert.deepEqual(args,['/user','/fo','csv','/nh']);return identity;}
  if(file===systemTool('icacls.exe')){grants.push(args);return '';}
  throw Error('unexpected-command');
 });
 try{privateDirectory(dir);}finally{run.mock.restore();}
 return {dir,grants};
}
const rule=(dir:string,sid:string)=>[dir,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'];

test('the data directory is locked down for a cloud-only Entra ID account',{skip:process.platform!=='win32'},t=>{
 const sid='S-1-12-1-1111111111-2222222222-3333333333-4444444444';
 const {dir,grants}=lockDown(t,'"azuread\\fixture","'+sid+'"\r\n');
 assert.deepEqual(grants,[rule(dir,sid)]);
});

test('the data directory lock-down keeps using the SID column of a local or domain account',{skip:process.platform!=='win32'},t=>{
 const sid='S-1-5-21-1111111111-2222222222-3333333333-1001';
 const local=lockDown(t,'"fixture-pc\\fixture","'+sid+'"\r\n');
 assert.deepEqual(local.grants,[rule(local.dir,sid)]);
 // An account name may itself look like a SID. Only the last field is one.
 const named=lockDown(t,'"fixture-pc\\S-1-1-0","'+sid+'"\r\n');
 assert.deepEqual(named.grants,[rule(named.dir,sid)]);
});

test('the data directory is never opened up when the account SID cannot be read',{skip:process.platform!=='win32'},t=>{
 const grants:string[][]=[];
 assert.throws(()=>lockDown(t,'"fixture-pc\\fixture","unavailable"\r\n',grants),{message:'current-user-sid-unavailable'});
 assert.deepEqual(grants,[]);
});
