import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {createSkinContactGate} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/skin-contact.js';

test('en ambas pieles la pose neutra y los brazos abiertos permiten contacto fisiológico',()=>{
  const rig=createAvatarRig(T),gate=createSkinContactGate(rig.bones,rig.rest);
  for(const pose of ['neutral','study','tpose','neutral']){
    rig.apply({pose,autoBlink:false});
    for(const model of ['female','male'])assert.deepEqual([...gate.measure(model)],[],model+' '+pose);
  }
  rig.skeleton.dispose();
});

test('las yemas distales de ambas variantes detectan el cruce y vuelven a separarse',()=>{
  const rig=createAvatarRig(T),gate=createSkinContactGate(rig.bones,rig.rest);
  const v=()=>new T.Vector3();
  function middleTip(side){
    const name='middle3.'+side,bind=rig.rest.get(name);
    return v().fromArray(bind.end).sub(v().fromArray(bind.position)).applyMatrix4(rig.bones[name].matrixWorld);
  }
  function placeTips(gap){
    rig.apply({pose:'tpose',autoBlink:false});
    // Translate the entire right arm as a rigid fixture. The palms are far
    // apart and only the terminal fingertips can cross around this position.
    const left=middleTip('L'),along=left.clone().sub(rig.bones['middle3.L'].getWorldPosition(v())).normalize();
    const rightArm=rig.bones['upperArm.R'];
    const target=rightArm.getWorldPosition(v()).add(left).sub(middleTip('R')).addScaledVector(along,gap);
    rightArm.position.copy(rightArm.parent.worldToLocal(target));rightArm.updateWorldMatrix(true,true);
    assert.ok(rig.bones['hand.L'].getWorldPosition(v()).distanceTo(rig.bones['hand.R'].getWorldPosition(v()))>.25);
  }
  const pair='hand.L/hand.R';
  for(const gap of [.025,-.006,.025]){
    placeTips(gap);
    for(const model of ['female','male'])assert.equal(gate.measure(model).has(pair),gap<0);
  }
  for(const model of ['female','male']){
    let crossing=-.006,free=.025;
    for(let i=0;i<12;i++){
      const gap=(crossing+free)/2;placeTips(gap);
      if(gate.measure(model).has(pair))crossing=gap;else free=gap;
    }
    assert.ok(free-crossing<.000008);
    placeTips(crossing);assert.ok(gate.measure(model).has(pair));
    placeTips(free);assert.ok(!gate.measure(model).has(pair));
    // Submillimetre near-touch stays free on a newly observed pose and
    // enters the small clearance envelope only when recovering a crossing.
    placeTips(free+.0005);
    assert.ok(!gate.measure(model).has(pair));
    assert.ok(gate.measure(model,null,null,.0015).has(pair));
    assert.ok(!gate.measure(model).has(pair));
    placeTips(.025);
    assert.ok(!gate.measure(model,null,null,.0015).has(pair));
  }
  rig.skeleton.dispose();
});

test('la mano encerrada se distingue de las mismas manos delante y detrás del abdomen',()=>{
  const rig=createAvatarRig(T),gate=createSkinContactGate(rig.bones,rig.rest),contained=new Set();
  for(const z of [.027,.33,-.33,.027]){
    rig.apply({pose:'tpose',autoBlink:false});
    const arm=rig.bones['upperArm.L'],wristTarget=new T.Vector3(-.10,1.12,z);
    const move=wristTarget.sub(rig.getJointWorld('hand.L'));
    arm.position.copy(arm.parent.worldToLocal(rig.getJointWorld(arm.name).add(move)));
    arm.updateWorldMatrix(true,true);
    for(const model of ['female','male']){
      assert.equal(gate.measure(model,contained).has('hand.L/torso'),z===.027,model);
      assert.equal(contained.has('hand.L/torso'),z===.027,model);
    }
  }
  rig.skeleton.dispose();
});
