import assert from 'node:assert/strict';
import test from 'node:test';
import {Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {fingerFrames} from '../visualization_tools/lsa_tensor_studio/web/model3d.js';
import {digitTissue} from '../visualization_tools/lsa_tensor_studio/web/hand-tissue.js';

test('bend and pressure move flesh relative to the fixed joint centres and leave the socket intact',()=>{
  const v=(x,y,z)=>new Vector3(x,y,z);
  const track=[v(0,-.1,0),v(0,0,0),v(0,.28,0),v(0,.36,-.18),v(0,.34,-.32)];
  const levels=[.125,1,2,2.65];
  const frames=fingerFrames(track,levels,v(0,0,1),1);
  const centers=frames.map(f=>f.center.clone());
  digitTissue(frames,levels,track,1,1,{pressure:[0,.7,0,0,0]},null);
  assert.equal(frames[0].warp,undefined);
  assert(frames[1].warp(0,.1).length()>.001);
  assert(frames[3].warp(0,-.1).dot(frames[3].axis)>.004);
  assert(frames.every((f,i)=>centers[i].distanceTo(f.center)<1e-9));
});
