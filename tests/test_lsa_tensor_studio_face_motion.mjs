import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as T from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {capturePose,validCapture} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/lsa-capture.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {projectFrame} from '../visualization_tools/lsa_tensor_studio/web/pose-derivatives.js';

const neutral=JSON.parse(readFileSync(new URL('../pages/canonical-face.json',import.meta.url)));
const vector=(x,y,z)=>new T.Vector3(x,y,z);
const mid=(a,b)=>a.clone().lerp(b,.5);
function points() {
  const p=neutral.map(([x,y,z])=>vector(x,y,z));
  const gaze=vector(.28,.16,0);
  p[468]=mid(p[33],p[133]).add(gaze);
  p[473]=mid(p[263],p[362]).add(gaze);
  return p;
}
function frameFrom(p, rotation=new T.Quaternion(), scale=.014, translation=vector(0,0,0)) {
  const frame={width:1000,height:800,sample_aspect_num:6,sample_aspect_den:5,
    xy:Array(553).fill(null),usable:Array(553).fill(false),native_xyz:Array(553).fill(null),
    native_valid:Array(553).fill(null)};
  const aspect=1.5;
  p.forEach((source,i)=>{
    if (!source) return;
    const {x,y,z}=source.clone().multiplyScalar(scale).applyQuaternion(rotation).add(translation);
    const id=33+i;
    frame.xy[id]=[.5+x/aspect,.5-y];
    frame.usable[id]=true;
    frame.native_xyz[id]=[...frame.xy[id],-z/aspect];
    frame.native_valid[id]=[true,true,true];
  });
  return frame;
}
function close(actual,expected,tolerance=1e-9) {
  assert.ok(Math.abs(actual-expected)<tolerance,`${actual} ≠ ${expected}`);
}

test('sin coeficientes cada lado conserva su expresión al girar, inclinar y escalar la cara',()=>{
  const p=points();
  p[386]=p[374].clone();
  p[159].y+=.83;
  p[300].y+=1.2;
  p[336].y+=1.3;
  p[107].y-=1.3;
  p[291].y+=1.1;
  p[61].y-=1.3;
  p[267].y+=1.05;
  p[84].y-=.9;
  const base=capturePose(frameFrom(p));
  const q=new T.Quaternion().setFromEuler(new T.Euler(.30,-.42,2.15));
  const moved=capturePose(frameFrom(p,q,.020,vector(.08,-.03,.26)));
  assert.deepEqual(base.blendshapes,{});
  assert.ok(validCapture(base));
  for (const [key,value] of Object.entries(base.faceMotion)) close(moved.faceMotion[key],value);
  const m=base.faceMotion;
  assert.ok(m.eyeBlinkLeft>.95 && m.eyeBlinkRight===0 && m.eyeWideRight>.7);
  assert.ok(m.browOuterUpLeft>.9 && m.browDownRight>.9);
  assert.ok(m.browInnerUpLeft>.9 && m.browInnerUpRight<.001);
  assert.ok(m.mouthSmileLeft>.7 && m.mouthSmileRight===0);
  assert.ok(m.mouthFrownRight>.8 && m.mouthFrownLeft===0);
  assert.ok(m.mouthUpperUpLeft>.7 && m.mouthLowerDownRight>.5);
  assert.equal(m.eyeLookOutLeft,undefined);
  assert.ok(m.eyeLookInRight>.25 && m.eyeLookUpRight>.15);
  assert.equal(m.cheekPuff,undefined);
  assert.equal(m.mouthPressRight,undefined);
});

test('la cara conserva los ceros medidos y sólo estima canales con observaciones locales',()=>{
  const p=points(),frame=frameFrom(p);
  frame.face_expression={browInnerUp:.22,eyeLookDownRight:0,eyeBlinkLeft:0,mouthPressLeft:.38,noseSneerLeft:.24};
  // Retain finite placeholders behind each independent mask.
  frame.usable[33+473]=false;
  frame.native_valid[33+300][0]=false;
  frame.native_valid[33+291][1]=false;
  frame.native_valid[33+13][2]=false;
  const unchanged=structuredClone(frame);
  const capture=capturePose(frame);
  assert.deepEqual(frame,unchanged);
  assert.deepEqual(capture.blendshapes,frame.face_expression);
  assert.ok(validCapture(capture));
  for(const key of ['eyeLookOutLeft','eyeLookInLeft','eyeLookUpLeft','browOuterUpLeft',
    'mouthSmileLeft','mouthFrownLeft','mouthPressRight','browInnerUpLeft','browInnerUpRight'])
    assert.equal(capture.faceMotion[key],undefined,key);
  for(const key of ['eyeLookDownRight','eyeBlinkLeft','mouthPressLeft','browInnerUp','noseSneerLeft'])
    assert.equal(capture.faceMotion[key],frame.face_expression[key]);
  for(const key of ['eyeLookInRight','mouthSmileRight','browOuterUpRight'])
    assert.ok(Number.isFinite(capture.faceMotion[key]),key);
  frame.native_xyz[33+13][2]=123456;
  frame.xy[33+300][0]=123456;
  assert.deepEqual(capturePose(frame),capture);
  const legacy={...capture};
  delete legacy.faceMotion;
  assert.ok(validCapture(legacy));
  for (const invalid of [null,[],{jawOpen:2},{jawOpen:NaN},{placeholder:.3}])
    assert.ok(!validCapture({...legacy,faceMotion:invalid}));
  frame.usable.fill(false);
  assert.equal(capturePose(frame).faceMotion,undefined);
});

test('la cabeza coincide con los ejes de Avatar 3D aunque se desplace la mandíbula',()=>{
  const p=points(),q=new T.Quaternion().setFromEuler(new T.Euler(.35,-.42,.24));
  const frame=frameFrom(p,q),base=capturePose(frame);
  const rig=createAvatarRig(T);
  rig.apply({capture:base,face:base.face,autoBlink:false});
  const orientation=rig.bones.head.getWorldQuaternion(new T.Quaternion());
  const f=projectFrame(frame,'face').positions.slice(33);
  const x=f[263].clone().sub(f[33]).normalize();
  const y=f[10].clone().sub(f[2]).projectOnPlane(x).normalize();
  close(vector(1,0,0).applyQuaternion(orientation).angleTo(x),0,1e-6);
  close(vector(0,1,0).applyQuaternion(orientation).angleTo(y),0,1e-6);
  p[152].add(vector(1.3,-1.5,-.7));
  p[14].y-=.8;
  const jaw=capturePose(frameFrom(p,q));
  assert.deepEqual(jaw.rotations.head,base.rotations.head);
  assert.ok(jaw.face.jaw>base.face.jaw && jaw.faceMotion.jawLeft>base.faceMotion.jawLeft);
});

test('un ojo aislado admite cierre observado y la oclusión de su párpado retira la estimación',()=>{
  const p=points(),isolated=[];
  for(const i of [263,362,386,374,473])isolated[i]=p[i];
  isolated[386]=isolated[374].clone();
  const frame=frameFrom(isolated),closed=capturePose(frame);
  assert.equal(closed.faceMotion.eyeBlinkLeft,1);
  assert.equal(closed.faceMotion.eyeBlinkRight,undefined);
  assert.equal(closed.faceMotion.eyeLookUpLeft,undefined);
  frame.usable[33+374]=false;
  const hidden=capturePose(frame);
  assert.equal(hidden.faceMotion,undefined);
  assert.deepEqual(hidden.face,{blink:0,jaw:0,brow:0,smile:0,lookX:0,lookY:0});
});

test('una ceja por debajo de la altura canónica conserva movimientos pequeños de ambos sentidos',()=>{
  const p=points();
  for(const i of [300,336])p[i].y-=.58;
  const low=capturePose(frameFrom(p)).faceMotion;
  for(const i of [300,336])p[i].y+=.10;
  const lifted=capturePose(frameFrom(p)).faceMotion;
  assert.ok(low.browOuterUpLeft>0 && lifted.browOuterUpLeft>low.browOuterUpLeft);
  assert.ok(lifted.browInnerUpLeft>low.browInnerUpLeft && lifted.browInnerUpLeft<.03);
  assert.ok(lifted.browDownLeft<low.browDownLeft);
  close(lifted.browInnerUpRight,low.browInnerUpRight);
});

test('los iris fijan la mirada relativa a la cabeza sin confundir el guiño con mirada vertical',()=>{
  const p=points(),q=new T.Quaternion().setFromEuler(new T.Euler(.16,-.33,2.07));
  const capture=capturePose(frameFrom(p,q));
  assert.ok(capture.faceMotion.eyeLookOutLeft>0 && capture.faceMotion.eyeLookInRight>0);
  assert.ok(capture.face.lookY>0);
  const rig=createAvatarRig(T);
  rig.apply({capture,face:capture.face,autoBlink:false});
  for(const name of ['eye.L','eye.R']){
    const forward=vector(0,0,1).applyQuaternion(rig.bones[name].getWorldQuaternion(new T.Quaternion()))
      .applyQuaternion(rig.bones.head.getWorldQuaternion(new T.Quaternion()).invert());
    assert.ok(forward.x>0 && forward.y>0);
  }
  p[386].lerp(p[374],.47);
  const half=capturePose(frameFrom(p,q));
  assert.ok(half.faceMotion.eyeBlinkLeft>capture.faceMotion.eyeBlinkLeft);
  close(half.faceMotion.eyeLookUpLeft,capture.faceMotion.eyeLookUpLeft);
});
