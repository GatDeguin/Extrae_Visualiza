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
  for(const gap of [.025,-.006,.025]){
    rig.apply({pose:'tpose',autoBlink:false});
    // Translate the entire right arm as a rigid fixture. The palms are far
    // apart and only the terminal fingertips can cross around this position.
    const left=middleTip('L'),along=left.clone().sub(rig.bones['middle3.L'].getWorldPosition(v())).normalize();
    const rightArm=rig.bones['upperArm.R'];
    const target=rightArm.getWorldPosition(v()).add(left).sub(middleTip('R')).addScaledVector(along,gap);
    rightArm.position.copy(rightArm.parent.worldToLocal(target));rightArm.updateWorldMatrix(true,true);
    assert.ok(rig.bones['hand.L'].getWorldPosition(v()).distanceTo(rig.bones['hand.R'].getWorldPosition(v()))>.25);
    for(const model of ['female','male'])assert.equal(gate.measure(model).has('hand.L/hand.R'),gap<0);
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
