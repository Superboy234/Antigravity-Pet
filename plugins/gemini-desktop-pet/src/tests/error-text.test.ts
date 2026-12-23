import assert from 'node:assert/strict';
import test from 'node:test';
import {errorText} from '../error-text';
import {foreground} from '../foreground';
import {navigate} from '../navigation';

test('an error from the main process is shown without the wrapper Electron adds',()=>{
 assert.equal(errorText(Error("Error invoking remote method 'pet:invoke': Error: 尚未確認導航目的地（bridge-unavailable）")),'尚未確認導航目的地（bridge-unavailable）');
 assert.equal(errorText(Error("Error invoking remote method 'pet:invoke': TypeError: broken")),'broken');
 assert.equal(errorText(Error('本機錯誤')),'本機錯誤');
 assert.equal(errorText(undefined),'操作失敗');
});

test('a failed navigation or window activation says why',async()=>{
 const saved={test:process.env.GEMINI_PET_TEST,data:process.env.AGY_BRIDGE_DATA};
 // Without a bridge directory, test mode answers with a fixed code and never opens a pipe.
 process.env.GEMINI_PET_TEST='1';delete process.env.AGY_BRIDGE_DATA;
 try{
  await assert.rejects(navigate(),{message:'尚未確認導航目的地（isolated-test-not-connected）'});
  await assert.rejects(foreground(),{message:'尚未確認 Antigravity 已到前景（isolated-test-not-connected）'});
 }finally{
  if(saved.test===undefined)delete process.env.GEMINI_PET_TEST;else process.env.GEMINI_PET_TEST=saved.test;
  if(saved.data!==undefined)process.env.AGY_BRIDGE_DATA=saved.data;
 }
});
