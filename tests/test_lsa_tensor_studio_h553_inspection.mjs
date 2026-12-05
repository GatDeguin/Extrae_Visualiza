import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector3,PerspectiveCamera} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {inspectH553,drawH553,observedSlotForJoint} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/h553-inspection.js';

test('registro H553 independiente del rig, en píxeles de origen con SAR, foco HD, órbita, huecos y copia',()=>{
  const f={width:400,height:200,sample_aspect_num:2,sample_aspect_den:1,xy:Array(553).fill(null),usable:Array(553).fill(false)};
  function add(slot,x,y){f.xy[slot]=[x,y];f.usable[slot]=true;}
  add(11,.6,.3);add(12,.4,.3);add(13,.7,.4);add(33,.55,.2);add(511,.73,.49);add(520,.72,.39);add(519,.7,.39);
  const c={hands:[Array(21).fill(null),Array(21).fill(null)]};
  c.hands[0][0]=[0,0,0];c.hands[0][9]=[-.04,.1,-.03];c.hands[0][8]=[-.12,.1,-.05];
  const bones={'upperArm.L':[.8,0,0],'upperArm.R':[-.8,0,0],'forearm.L':[1.66,-.24,.4],
    'hand.L':[1.84,-.38,.2],'middle1.L':[1.76,-.18,.1],'indexTip.L':[1.6,-.18,.1]};
  const point=id=>bones[id]?new Vector3(...bones[id]):null;
  const inspect=(options={})=>inspectH553(f,c,point,options);
  const before=JSON.stringify([f,c]),out=inspect({slot:13,region:'pose'});
  assert.equal(out.pairs,1);
  assert.ok(Math.abs(out.meanPx-5)<1e-10); // dx=3 raw pixels (SAR=2), dy=4 raw pixels
  assert.match(out.readout,/H553 13.*5,0 px/);
  const fid=inspect({region:'face',slot:33});
  assert.equal(fid.pairs,0);assert.equal(fid.markers[0].joint,null);assert.match(fid.readout,/sin articulación equivalente/);
  const hand=inspect({detailSide:'left'});
  assert.equal(hand.markers.length,3);assert.match(hand.readout,/relieve local estimado/);
  assert.ok(Math.abs(hand.markers.find(m=>m.slot===519).pos.z-.1)<1e-9);
  assert.ok(Math.abs(hand.markers.find(m=>m.slot===519).errorPx)<1e-9);
  const camera=new PerspectiveCamera(45,1,.01,100),arcs=[];
  const noOp=()=>{},ctx=new Proxy({arc:(...coords)=>arcs.push(coords)},{get:(obj,key)=>obj[key]??noOp});
  camera.position.set(0,0,4);camera.lookAt(0,0,0);camera.updateMatrixWorld();
  drawH553(ctx,out,camera,400,400,13);const front=arcs[0][0];arcs.length=0;
  camera.position.set(3,0,3);camera.lookAt(0,0,0);camera.updateMatrixWorld();
  drawH553(ctx,out,camera,400,400,13);assert.ok(Math.abs(arcs[0][0]-front)>1);
  assert.equal(JSON.stringify([f,c]),before);
  add(15,.72,.48);
  assert.equal(observedSlotForJoint('hand.L',f,null,'pose'),15);
  assert.equal(observedSlotForJoint('hand.L',f,null,'left'),511);
  f.native_valid=Array.from({length:553},()=>[true,true,true]);
  f.native_valid[519][1]=false;
  assert.equal(f.usable[519],true);assert.ok(f.xy[519].every(Number.isFinite));
  assert.match(inspect({detailSide:'left',slot:519}).readout,/sin observación/);
  assert.ok(!inspect({detailSide:'left'}).markers.some(m=>m.slot===519));
  f.native_valid[519]=[true,true,false];
  assert.ok(Math.abs(inspect({detailSide:'left'}).markers.find(m=>m.slot===519).pos.z-.2)<1e-9);
  f.usable[511]=false;assert.match(inspect({detailSide:'left'}).readout,/Faltan referencias/);
  f.usable.fill(false);assert.equal(inspect().markers.length,0);
  assert.equal(inspectH553(f,null,point).readout,'');
});
