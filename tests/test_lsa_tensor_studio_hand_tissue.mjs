import assert from 'node:assert/strict';
import test from 'node:test';
import {Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {fingerFrames} from '../visualization_tools/lsa_tensor_studio/web/model3d.js';
import {digitTissue, palmPoseFeatures} from '../visualization_tools/lsa_tensor_studio/web/hand-tissue.js';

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

const vec=(x,y,z)=>new Vector3(x,y,z);
const straight=[-.2,0,.3,.5,.67].map(y=>vec(0,y,0));
const dorsal=vec(0,0,1);

test('side, volar and end-on supports indent separate ellipses while the nail bed stays seated',()=>{
  const levels=[2.625,2.75,2.97];
  function load(normal) {
    const f=fingerFrames(straight,levels,dorsal,1);
    digitTissue(f,levels,straight,1,1,{pressure:[0,1],padNormals:[null,normal]},null);
    assert.deepEqual(f.flexion,[0,0,0]);
    assert(f[0].warp(0,.09).length()<1e-9);
    assert(Math.abs(f[0].across.length()-1)<1e-9);
    return f;
  }
  const side=load([1,0,0]), volar=load([0,0,-1]), end=load([0,1,0]);
  assert(side[1].warp(.1,0).x<-.018);
  assert(Math.abs(side[1].warp(-.1,0).x)<.002);
  assert(volar[1].warp(0,-.1).z>.020);
  assert(end[2].warp(0,-.01).y<-.020);
  const unloadedEnd=volar[2].warp(0,-.01).y;
  assert(Math.abs(unloadedEnd)<.003);
});

test('cross-sections use measured breadth, thickness and offset separately and retain the root',()=>{
  const levels=[.125,.65,1.65,2.65], f=fingerFrames(straight,levels,dorsal,1);
  const ref=[[.25,.20],[.20,.17],[.18,.15]];
  digitTissue(f,levels,straight,1,1,{sections:[null,[
    {breadth:.50,thickness:.01,centerOffset:.08},null,{breadth:null,thickness:.18,centerOffset:0},
  ]]},null,.125,ref);
  assert.equal(f[0].warp,undefined);
  assert(Math.abs(f[1].across.length()-1.23)<1e-7);
  assert(Math.abs(f[1].axis.length()-.78)<1e-7);
  assert(f[1].warp(.04,-.05).x>0 && f[1].warp(.04,-.05).x<.05);
  assert(Math.abs(f[2].across.length()-1)<1e-7);
  assert(Math.abs(f[3].axis.length()-1.2)<1e-7);
});

test('opposition shifts the thenar belly, opening stretches only the corresponding web, and sockets are fixed',()=>{
  const p=Array(21).fill(null);
  p[0]=vec(0,0,0);p[1]=vec(.22,.26,-.03);p[2]=vec(.62,.50,-.06);p[4]=vec(.8,.70,-.12);
  for(const [d,x] of [.5,1/6,-1/6,-.5].entries()) {
    const root=5+4*d;
    p[root]=vec(x,.95,0);p[root+1]=vec(x,1.35,0);p[root+2]=vec(x,1.65,0);
  }
  const axes={across:vec(1,0,0),along:vec(0,1,0),normal:dorsal,width:1};
  function warp(p,opposition,x,y,z,free=1) {
    const out=vec(0,0,0);
    palmPoseFeatures(p,axes,{opposition}).palmWarp(out,x,y,z,free,1,axes.across,axes.along,dorsal);
    return out;
  }
  assert(warp(p,1,.19,.46,-.19).z < warp(p,0,.19,.46,-.19).z-.06);
  assert(warp(p,0,.5*(.36+.64*.60),.60,.15).z>.025);
  p[6].x+=.32;
  assert(warp(p,0,1/3,.858,.10).y<-.03);
  assert(Math.abs(warp(p,0,-1/3,.858,.10).y)<.001);
  assert(warp(p,1,1/3,.858,.10,0).length()===0);
});
