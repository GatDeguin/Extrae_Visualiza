import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {capturePose} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/lsa-capture.js';
import {captureForPosture,createCapturePlayback} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/capture-playback.js';
import {initialState,parsePoseFile,poseDocument} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/studio-session.js';

function signingFrame(index){
  const xy=Array(553).fill(null),native_xyz=Array(553).fill(null),usable=Array(553).fill(false);
  function observe(id,x,y,z){
    xy[id]=[x,y];native_xyz[id]=[x,y,z];usable[id]=true;
  }
  for(const [side,sign] of [1,-1].entries()){
    const place=(id,x,y,z)=>observe(id+side,.5+sign*x,y,z);
    observe(side?5:2,.5+.035*sign,.16+.008*sign*index,-.1);
    place(9,.025,.20,-.095);
    place(11,.11,.28-.007*index*sign,-.01*index*sign);
    place(13,.18,.41-.02*index,-.02);
    place(15,.08,.33-.04*index,-.05);
    place(23,.08,.58+.03*index*sign,.05*sign*index);
    place(25,.075+.075*index,.75-.04*index*sign,-.08*index);
    place(27,.09+.06*index,.93-.08*index*sign,.05*index);
    place(29,.095+.06*index,.94-.08*index*sign,.055*index);
    place(31,.12+.07*index,.95-.08*index*sign,-.04);
    const start=side?532:511;
    observe(start,...native_xyz[15+side]);
    for(let digit=0;digit<5;digit++)for(let level=0;level<4;level++){
      const [x,y,z]=native_xyz[start];
      observe(start+1+digit*4+level,x+sign*(digit-2)*.008,y-.02-level*.007,z-.003*level);
    }
  }
  return {index,frame_index:index,timestamp_us:index*33333,segment_id:1,width:1000,height:1000,xy,native_xyz,usable};
}

const pos=(rig,id)=>rig.bones[id].getWorldPosition(new T.Vector3());
const quat=(rig,id)=>rig.bones[id].getWorldQuaternion(new T.Quaternion());
const neutral=createAvatarRig(T);neutral.apply({pose:'neutral'});

test('la postura de pie planta ambas piernas y conserva la orientación y el espacio de la seña desde el tórax',()=>{
  const shown=createAvatarRig(T),tracked=createAvatarRig(T);
  let fullBodyMotion=0;
  for(const index of [0,1,2]){
    const raw=capturePose(signingFrame(index),'Ensayo');
    assert.ok(raw.rotations.pelvis && raw.rotations['shin.R'] && raw.rotations.chest && raw.rotations.head);
    tracked.apply({capture:captureForPosture(raw,'tracked')});
    shown.apply({capture:captureForPosture(raw,'standing')});
    for(const joint of ['pelvis','thigh.L','thigh.R','shin.L','shin.R','foot.L','foot.R','toes.L','toes.R']){
      assert.ok(pos(shown,joint).distanceTo(pos(neutral,joint))<1e-9,joint+' posición');
      assert.ok(quat(shown,joint).angleTo(quat(neutral,joint))<1e-6,joint+' orientación');
    }
    fullBodyMotion=Math.max(fullBodyMotion,pos(tracked,'toes.R').distanceTo(pos(shown,'toes.R')));
    for(const joint of ['chest','neck','head','upperArm.R','forearm.L','hand.R','index3.L']){
      assert.ok(quat(shown,joint).angleTo(quat(tracked,joint))<1e-6,joint+' orientación');
      const fromChest=rig=>pos(rig,joint).sub(pos(rig,'chest'));
      assert.ok(fromChest(shown).distanceTo(fromChest(tracked))<1e-8,joint+' posición relativa');
    }
  }
  assert.ok(fullBodyMotion>.05,'en seguimiento completo los dedos del pie se mueven más de 5 cm');
});

test('la elección de postura se puede invertir y la búsqueda hacia atrás reproduce e importa la captura original',()=>{
  const continuity=createCapturePlayback();
  const samples=[0,1,2].map(i=>capturePose(signingFrame(i),'Fuente','Texto'));
  const originalJson=JSON.stringify(samples);
  const first=captureForPosture(continuity.update(samples[0],true,'a').capture,'standing');
  for(const raw of samples.slice(1)){
    const display=continuity.update(raw,true,'a').capture;
    const standing=captureForPosture(display,'standing');
    assert.equal(captureForPosture(display,'tracked'),display);
    assert.notDeepEqual(standing.rotations,raw.rotations);
    assert.equal(standing.hands,display.hands);
    assert.equal(standing.face,display.face);
    assert.equal(standing.support,display.support);
    const state={...initialState(),capture:raw};
    const file=JSON.stringify(poseDocument(state,'female',null));
    assert.deepEqual(parsePoseFile(JSON.parse(file),initialState(),'female').state.capture,raw);
  }
  const seek=continuity.update(samples[0],false,'a').capture;
  assert.deepEqual(captureForPosture(seek,'standing'),first);
  assert.equal(captureForPosture(seek,'tracked'),samples[0]);
  assert.equal(JSON.stringify(samples),originalJson);
  const empty=signingFrame(4);empty.usable.fill(false);
  const missing=capturePose(empty);
  assert.equal(captureForPosture(missing,'standing'),missing);
  assert.equal(captureForPosture(null,'standing'),null);
});
