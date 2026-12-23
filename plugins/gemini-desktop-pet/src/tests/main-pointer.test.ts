import assert from 'node:assert/strict';
import test from 'node:test';
import {FAR_MS,NEAR_MS,hoverSample} from '../pointer-sampling';

test('the sampling delay follows the distance to the nearest hit region',()=>{
 const rects=[{x:0,y:0,width:10,height:10},{x:500,y:0,width:10,height:10}];
 assert.deepEqual(hoverSample(rects,10,10),{inside:true,delay:NEAR_MS});
 assert.deepEqual(hoverSample(rects,11,10),{inside:false,delay:NEAR_MS});
 assert.deepEqual(hoverSample(rects,270,5),{inside:false,delay:NEAR_MS});
 assert.deepEqual(hoverSample(rects,255,300),{inside:false,delay:FAR_MS});
 assert.deepEqual(hoverSample([],0,0),{inside:false,delay:FAR_MS});
});
