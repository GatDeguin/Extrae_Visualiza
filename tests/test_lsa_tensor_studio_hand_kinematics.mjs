import assert from 'node:assert/strict';
import test from 'node:test';
import {Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {applyHandMotion, interpolateHandMotion} from '../visualization_tools/lsa_tensor_studio/web/hand-kinematics.js';
import {interpolateFrame} from '../visualization_tools/lsa_tensor_studio/web/avatar-motion.js';

function hand(angle=0) {
  const points = [[0,0,0]];
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let d=0; d<5; d++) {
    const x = .04 - .017*d;
    for (let j=0; j<4; j++) {
      const y = .085 + j*.024, z = .003*j*j;
      points.push([c*x-s*y, s*x+c*y, z]);
    }
  }
  return {points, width:.068, pressure:[0,0,0,0,0], roll:[0,0,0,0,0],
    opposition:.22, contacts:[], inferred:Array(21).fill(false)};
}

const dist=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));

test('articulated interpolation follows rotations with rigid lengths and exact holds',()=>{
  const a=hand(), b=hand(2*Math.PI/3);
  const halfway=interpolateHandMotion([a,null],[b,null],.5)[0];
  assert(halfway.points[8][1]>0);
  for(let d=0;d<5;d++) {
    const root=1+d*4;
    for(let j=root+1;j<=root+3;j++)
      assert(Math.abs(dist(halfway.points[j],halfway.points[j-1])-dist(a.points[j],a.points[j-1]))<1e-9);
  }
  const expected=hand(Math.PI/3);
  halfway.points.forEach((p,i)=>assert(dist(p,expected.points[i])<1e-8));
  assert.deepEqual(interpolateHandMotion([a,null],[b,null],0)[0],a);
  assert.deepEqual(interpolateHandMotion([a,null],[b,null],1)[0],b);
  const held=interpolateHandMotion([a,null],[a,null],.7)[0];
  held.points.forEach((p,i)=>assert(dist(p,a.points[i])<1e-8));
});

test('display copy keeps raw overlays, masks and missing fingers independent',()=>{
  const a=hand(), b=hand();
  a.inferred[7]=true;
  b.points[6]=null;
  const raw=Array(553).fill(null);
  raw[511]=new Vector3(1,2,3);
  const blended=interpolateHandMotion([a,null],[b,null],.3);
  assert.equal(blended[0].points[6],null);
  assert.equal(blended[0].points[8],null);
  const {positions,hands}=applyHandMotion({hand_motion:blended},raw);
  assert.equal(hands[0].inferred[7],true);
  assert.deepEqual(positions[511].toArray(),[0,0,0]);
  assert.deepEqual(raw[511].toArray(),[1,2,3]);
});

test('contact onset and optical support use physical frame clocks',()=>{
  const a=hand(), b=hand();
  b.contacts=[{digit:0,otherDigit:1,target:'self',phase:'onset'}];
  b.pressure=[.6,.6,0,0,0];
  const f={frame_index:4,segment_id:0,time_valid:true,timestamp_us:0,width:10,height:10,
    xy:[[.1,.2]],hand_motion:[a,null],hand_surface:[[[.1,.2,.8,.1,.8]]]};
  const g={...f,frame_index:5,timestamp_us:40_000,hand_motion:[b,null],hand_surface:[[[0,0,0,0,0]]]};
  const blend=interpolateFrame(f,g,.99);
  assert.equal(blend.hand_motion[0].pressure[0],0);
  assert.deepEqual(blend.hand_motion[0].contacts,[]);
  assert.equal(blend.hand_surface[0][0][2],0);
  assert.equal(blend.hand_surface[0][0][4],0);
  assert.equal(interpolateFrame(f,g,1).hand_motion[0].contacts[0].phase,'onset');
});
