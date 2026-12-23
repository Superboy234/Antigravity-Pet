import assert from 'node:assert/strict';
import test from 'node:test';
import {findAppHosts,ownsStopRecord,recordedExitCode,requestExpired,systemTool} from '../host-support';

test('system tools resolve to absolute System32 paths whatever PATH says',()=>{
 assert.equal(systemTool('taskkill.exe',{SystemRoot:'D:\\Win'}),'D:\\Win\\System32\\taskkill.exe');
 assert.equal(systemTool('powershell.exe',{SystemRoot:'C:\\Windows'}),'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
 for(const SystemRoot of [undefined,'','Windows','\\\\server\\share'])assert.equal(systemTool('tasklist.exe',{SystemRoot}),'C:\\Windows\\System32\\tasklist.exe');
});

test('the unmanaged lookup accepts one id, many ids or a failed query',()=>{
 let tool='';
 assert.deepEqual(findAppHosts(file=>{tool=file;return '[12,34]';}),[12,34]);
 assert.match(tool,/^[A-Z]:\\.*\\powershell\.exe$/i);
 assert.deepEqual(findAppHosts(()=>'56'),[56]);
 assert.deepEqual(findAppHosts(()=>''),[]);
 assert.deepEqual(findAppHosts(()=>{throw Error('timeout');}),[]);
});

test('host requests expire by age, tolerate small clock skew and need a timestamp',()=>{
 assert.equal(requestExpired(100000,114000),false);
 assert.equal(requestExpired(100000,116000),true);
 assert.equal(requestExpired(104000,100000),false);
 assert.equal(requestExpired(106000,100000),true);
 for(const at of [undefined,null,NaN,'100000'])assert.equal(requestExpired(at,100000),true);
});

test('a stop record counts only for the child that wrote it',()=>{
 const child={pid:7,startedAt:1000,registered:false};
 assert.equal(ownsStopRecord({pid:null,stopped:2000,stoppedPid:7},child),true);
 assert.equal(ownsStopRecord({pid:null,stopped:2000,stoppedPid:8},{...child,registered:true}),false);
 assert.equal(ownsStopRecord({pid:null,stopped:2000},child),false);
 assert.equal(ownsStopRecord({pid:null,stopped:2000},{...child,registered:true}),true);
 assert.equal(ownsStopRecord({pid:null,stopped:900,stoppedPid:7},child),false);
 assert.equal(ownsStopRecord({pid:7,started:1000},child),false);
 assert.equal(ownsStopRecord({pid:null,stopped:2000},{...child,pid:undefined,registered:true}),false);
 assert.equal(ownsStopRecord(null,child),false);
 assert.deepEqual([1,2,0,-1,256,1.5,'1',undefined].map(exitCode=>recordedExitCode({exitCode})),[1,2,0,0,0,0,0,0]);
});
