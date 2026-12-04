import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {demoFrame, detectedFrame, regionTensor, relationsFor} from '../pages/frames.mjs';

test('el ejemplo anima las dos manos y conserva los 553 slots del extractor', () => {
  const face=JSON.parse(readFileSync(new URL('../pages/canonical-face.json',import.meta.url)));
  const start=demoFrame(face,0), middle=demoFrame(face,3);
  assert.equal(start.native_xyz.length,553);
  assert.equal(start.usable.slice(33,511).filter(Boolean).length,478);
  assert.equal(start.world.pose.length,33);
  for (const tip of [519,540]) assert.notDeepEqual(start.native_xyz[tip],middle.native_xyz[tip]);
});

test('los puntos ausentes conservan su índice y quedan fuera de los cálculos', () => {
  const p=(x,y,visibility=1)=>({x,y,z:0,visibility});
  const f=detectedFrame({poseLandmarks:[[p(0,0),p(1,1),p(.5,.5,.1)]]},640,320,.125,4);
  assert.equal(f.timestamp_us,125000);
  assert.deepEqual(f.usable.slice(0,4),[true,true,false,false]);
  assert.deepEqual(regionTensor(f,[0,1,2,3]),{count:2,covariance:[[1,.5],[.5,.25]]});
  assert.equal(regionTensor(f,[511,512]).covariance,null);
  assert.deepEqual(relationsFor(f,[{kind:'a',source:0,target:1},{kind:'b',source:1,target:2}]),
    [{kind:'a',source:0,target:1,value:Math.hypot(2,1)}]);
});

