import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {createSkinContactGate} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/skin-contact.js';

const v=(x,y,z)=>new T.Vector3(x,y,z);
function bindCapture(rig){
  return {support:[1,0,21,21],face:{},channels:{},
    rotations:Object.fromEntries(rig.names.map(id=>[id,[0,0,0,1]]))};
}
// Pose two rigid arm links at a known wrist target. Preserve the authored
// palm orientation so this fixture does not depend on the capture estimator.
function place(rig,capture,side,target,pole){
  const upper='upperArm.'+side,fore='forearm.'+side,hand='hand.'+side;
  const state={capture,pose:'neutral',ground:false};
  rig.apply(state);
  const shoulder=rig.getJointWorld(upper),elbow=rig.getJointWorld(fore),wrist=rig.getJointWorld(hand);
  const length1=shoulder.distanceTo(elbow),length2=elbow.distanceTo(wrist);
  const axis=target.clone().sub(shoulder),length=axis.length();axis.normalize();
  assert.ok(length<length1+length2 && length>Math.abs(length1-length2));
  const along=(length*length+length1*length1-length2*length2)/(2*length);
  const across=pole.clone().addScaledVector(axis,-axis.dot(pole)).normalize();
  const mid=shoulder.clone().addScaledVector(axis,along).addScaledVector(across,Math.sqrt(length1*length1-along*along));
  for(const [id,child,to] of [[upper,fore,mid],[fore,hand,target]]){
    const base=rig.getJointWorld(id),bone=rig.bones[id],quat=new T.Quaternion();
    const desired=new T.Quaternion().setFromUnitVectors(rig.getJointWorld(child).sub(base).normalize(),to.clone().sub(base).normalize());
    const world=desired.multiply(bone.getWorldQuaternion(quat));
    capture.rotations[id]=bone.parent.getWorldQuaternion(quat).invert().multiply(world).toArray();
    rig.apply(state);
  }
  capture.rotations[hand]=rig.bones[hand].parent.getWorldQuaternion(new T.Quaternion()).invert().toArray();
}
const position=(rig,id)=>rig.getJointWorld(id);
function orientation(rig,id){return rig.bones[id].getWorldQuaternion(new T.Quaternion());}

for(const variant of ['male','female']){
  test(variant+' trae un brazo desde detrás de la espalda al espacio de señado del torso girado',()=>{
    for(const side of ['L','R']){
      const rig=createAvatarRig(T),capture=bindCapture(rig),sign=side==='L'?1:-1;
      place(rig,capture,side,v(.09*sign,1.34,-.31),v(sign,-1,-.4));
      capture.rotations.chest=new T.Quaternion().setFromAxisAngle(v(0,1,0),1.8*sign).toArray();
      const state={pose:'neutral',capture,ground:false,contactVariant:variant};
      rig.apply(state);
      const gate=createSkinContactGate(rig.bones,rig.rest),input=JSON.stringify(capture);
      const shoulder=position(rig,'upperArm.'+side);
      const forward=v(0,0,1).applyQuaternion(orientation(rig,'upperChest'));
      const depth=id=>position(rig,id+'.'+side).sub(shoulder).dot(forward);
      assert.ok(depth('hand')<-.25);
      assert.ok(!gate.measure(variant).has('hand.'+side+'/torso'),'mano completamente detrás');
      rig.apply({...state,avoidIntersections:true});
      assert.ok(depth('hand')>.04,'la muñeca debe aparecer delante');
      assert.ok(depth('forearm')>=-.003,'el codo acompaña hacia delante');
      assert.ok(!gate.measure(variant).has('hand.'+side+'/torso'));
      assert.equal(JSON.stringify(capture),input);
      rig.skeleton.dispose();
    }
  });
  test(variant+' recupera una mano dentro del pecho durante reproducción y conserva la captura al buscar otro cuadro',()=>{
    const rig=createAvatarRig(T),capture=bindCapture(rig),gate=createSkinContactGate(rig.bones,rig.rest);
    const state={pose:'neutral',capture,ground:false,contactVariant:variant};
    place(rig,capture,'L',v(.045,1.29,.015),v(1,-1,0));
    rig.apply(state);
    assert.ok(gate.measure(variant).has('hand.L/torso'));
    const raw=position(rig,'hand.L'),rotations=JSON.stringify(capture.rotations);
    for(const timestamp_us of [40000,80000,120000,40000]){
      capture.timestamp_us=timestamp_us;
      rig.apply({...state,avoidIntersections:true,contactPlaying:true,contactStream:'fixture'});
      const pairs=gate.measure(variant);
      assert.ok(!pairs.has('hand.L/torso') && !pairs.has('forearm.L/torso'));
      assert.ok(position(rig,'hand.L').z>raw.z+.04);
    }
    rig.apply(state);
    assert.equal(position(rig,'hand.L').distanceTo(raw),0);
    assert.equal(JSON.stringify(capture.rotations),rotations);
    rig.skeleton.dispose();
  });
  test(variant+' conserva la pose libre y separa muñecas coincidentes sin estirar los brazos',()=>{
    const rig=createAvatarRig(T),capture=bindCapture(rig);
    const state={pose:'neutral',capture,ground:false,contactVariant:variant};
    rig.apply(state);
    const free=position(rig,'hand.L');
    rig.apply({...state,avoidIntersections:true});
    assert.deepEqual(rig.contactRotations,{});
    assert.equal(free.distanceTo(position(rig,'hand.L')),0);
    const target=v(0,1.39,.31);
    place(rig,capture,'L',target,v(1,-1,0));place(rig,capture,'R',target,v(-1,-1,0));
    const original=JSON.stringify(capture);
    rig.apply(state);
    const palm=orientation(rig,'hand.L'),wrist=position(rig,'hand.L');
    const length=position(rig,'forearm.L').distanceTo(wrist);
    assert.ok(wrist.distanceTo(position(rig,'hand.R'))<1e-6);
    rig.apply({...state,avoidIntersections:true});
    const corrected=position(rig,'hand.L');
    assert.ok(corrected.distanceTo(position(rig,'hand.R'))>.025);
    assert.ok(corrected.distanceTo(wrist)<.15);
    assert.ok(Math.abs(position(rig,'forearm.L').distanceTo(corrected)-length)<1e-6);
    assert.ok(palm.angleTo(orientation(rig,'hand.L'))<1e-6);
    assert.ok(!('thumb1.L' in rig.contactRotations));
    rig.apply({...state,avoidIntersections:true});
    assert.ok(corrected.distanceTo(position(rig,'hand.L'))<1e-7);
    rig.apply(state);
    assert.equal(wrist.distanceTo(position(rig,'hand.L')),0);
    assert.equal(JSON.stringify(capture),original);
  });
}
