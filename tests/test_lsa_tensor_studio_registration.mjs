import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {capturePose,validCapture} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/lsa-capture.js';
import {bakeAvatarClip} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-animation.js';

const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
function fixture(){
  const frame={width:960,height:600,sample_aspect_num:5,sample_aspect_den:4,
    xy:Array(553).fill(null),usable:Array(553).fill(false),native_xyz:Array(553).fill(null),
    world:{pose:Array(33).fill(null),hands:[[],[]]}};
  // One world metre spans .8 image heights, including non-square source pixels.
  function add(id,p){
    const x=.5+p.x*.8/2,y=.45-p.y*.8;
    frame.xy[id]=[x,y];frame.usable[id]=true;
    frame.native_xyz[id]=[x,y,-p.z*.4];
    if(id<33)frame.world.pose[id]=[p.x,-p.y,-p.z];
  }
  const rig=createAvatarRig(T);
  rig.apply({pose:'neutral',autoBlink:false});
  const point=n=>rig.getJointWorld(n);
  const expected=[];
  for(const [i,s] of ['L','R'].entries()){
    const sign=i===0?1:-1;
    const source=point('upperArm.'+s),mid=point('forearm.'+s),end=point('hand.'+s);
    const shoulder=v(source.x,0,0);
    const arm=v(sign*.10,-.20,.10).setLength(mid.distanceTo(source));
    const fore=v(-sign*.17,.04,.11).setLength(end.distanceTo(mid));
    const elbow=shoulder.clone().add(arm),wrist=elbow.clone().add(fore);
    add(11+i,shoulder);add(13+i,elbow);add(511+21*i,wrist);
    // Real packages can have two different XY estimates of the same wrist.
    add(15+i,wrist.clone().add(v(sign*.055,-.03,0)));
    expected.push({elbow:arm,wrist:wrist.clone().sub(shoulder)});
  }
  return {frame,add,expected};
}

test('la muñeca de mano y el codo registran su posición con escala corporal, SAR y lateralidad',()=>{
  const {frame,expected}=fixture(),saved=structuredClone(frame);
  const capture=capturePose(frame),rig=createAvatarRig(T);
  assert.ok(validCapture(capture));assert.deepEqual(frame,saved);
  rig.apply({pose:'neutral',capture,face:capture.face,autoBlink:false});
  for(const [i,s] of ['L','R'].entries()){
    const shoulder=rig.getJointWorld('upperArm.'+s);
    const elbow=rig.getJointWorld('forearm.'+s).sub(shoulder),wrist=rig.getJointWorld('hand.'+s).sub(shoulder);
    assert.ok(elbow.distanceTo(expected[i].elbow)<1e-6,s+' elbow');
    assert.ok(wrist.distanceTo(expected[i].wrist)<1e-6,s+' wrist');
  }
  frame.usable[511]=false;
  const masked=capturePose(frame);
  assert.equal(masked.support[2],0);
  assert.deepEqual(masked.rotations['forearm.R'],capture.rotations['forearm.R']);
  assert.notDeepEqual(masked.rotations['forearm.L'],capture.rotations['forearm.L']);
});

test('la mirada binocular sigue el lado anatómico con blendshapes y admite ojos de pose ocultos',()=>{
  const {frame,add}=fixture();
  for(const [j,x,y] of [[33,-.05,.20],[133,-.025,.20],[263,.05,.20],[362,.025,.20],[10,0,.26],[152,0,.11]])
    add(33+j,v(x,y,0));
  frame.face_expression={eyeLookOutLeft:.9,eyeLookInRight:.7};
  // Missing pose eyes can coexist with a complete observed eye axis in the face.
  frame.world.pose[2]=[1,2,3];frame.world.pose[5]=[4,5,6];
  const right=capturePose(frame);
  frame.face_expression={eyeLookInLeft:.9,eyeLookOutRight:.7};
  const left=capturePose(frame),rig=createAvatarRig(T);
  const view=c=>{
    rig.apply({pose:'neutral',capture:c,face:c.face,autoBlink:false});
    return v(0,0,1).applyQuaternion(rig.bones['eye.L'].getWorldQuaternion(new T.Quaternion())).x;
  };
  assert.ok(view(right)>.25);assert.ok(view(left)<-.25);
  assert.deepEqual(right.rotations.head,left.rotations.head);
  assert.equal(right.rotations.neck,undefined);
});

test('los valores finitos detrás de una máscara por eje quedan fuera del registro',()=>{
  const {frame,add}=fixture();
  add(511+5,v(.20,.12,.01));add(511+6,v(.24,.14,.02));
  frame.native_valid=frame.xy.map(p=>p?[true,true,true]:[false,false,false]);
  frame.native_valid[13][0]=false;
  frame.native_valid[516][2]=false;
  frame.native_valid[517][1]=false;
  const raw=capturePose(frame);
  frame.xy[13][0]=.98;frame.native_xyz[516][2]=-9000;frame.xy[517][1]=.01;
  assert.deepEqual(capturePose(frame),raw);
  assert.equal(raw.hands[0][6],null);assert.equal(raw.rotations['upperArm.L'],undefined);
  // The observed XY of landmark 5 survives its unavailable native Z.
  assert.ok(raw.hands[0][5]);assert.equal(raw.rotations['index1.L'],undefined);
});

test('la flexión observada desplaza el bíceps de cada lado y la extensión y la oclusión lo liberan',()=>{
  const {frame,add}=fixture(),rig=createAvatarRig(T);
  const flexions=[0,110];
  for(const [i,theta] of flexions.entries()){
    const shoulder=v(frame.world.pose[11+i][0],0,0),elbow=shoulder.clone().add(v(0,-.22,0));
    const angle=T.MathUtils.degToRad(theta);
    const wrist=elbow.clone().add(v(0,-.2*Math.cos(angle),.2*Math.sin(angle)));
    add(13+i,elbow);add(15+i,wrist);add(511+21*i,wrist);
  }
  const capture=capturePose(frame);
  assert.ok(validCapture(capture));
  rig.apply({capture,pose:'neutral'});
  const referenceBend=46.37017304709532;
  assert.equal(rig.muscleValues['biceps.L'],0);
  assert.ok(Math.abs(rig.muscleValues['biceps.R']-(110-referenceBend)/78)<1e-8);
  frame.usable[16]=false;
  const partial=capturePose(frame);rig.apply({capture:partial,pose:'neutral'});
  assert.equal(partial.channels['forearm.R'],undefined);assert.equal(rig.muscleValues['biceps.R'],0);
  frame.usable[16]=true;frame.world=undefined;
  frame.native_valid=frame.xy.map(p=>p?[true,true,false]:[false,false,false]);
  const flat=capturePose(frame);
  assert.equal(flat.channels['forearm.R'],undefined);
  assert.ok(flat.rotations['forearm.R']);
});

test('MANUS conserva la mirada por ojo, el desplazamiento de mandíbula y la edición por región',()=>{
  const {frame,add}=fixture();add(33,v(.02,.04,0));
  frame.face_expression={eyeLookInRight:.8,eyeLookOutLeft:.2,eyeLookDownLeft:.5,
    jawLeft:.75,jawForward:.4,jawOpen:.3,eyeBlinkLeft:.7,mouthRollLower:.47};
  const capture=capturePose(frame),rig=createAvatarRig(T);
  const state={capture,autoBlink:false};
  rig.apply({});const neutral=rig.bones.jaw.position.clone();
  rig.apply(state);
  assert.ok(Math.abs(rig.channels['eye.L'].twist-5.4)<1e-8);
  assert.ok(Math.abs(rig.channels['eye.R'].twist-21.6)<1e-8);
  assert.equal(rig.channels['eye.L'].flex,-9.5);
  assert.equal(rig.channels['eye.R'].flex??0,0);
  assert.ok(Math.abs(rig.bones.jaw.position.x-neutral.x-.0045)<1e-8);
  assert.ok(Math.abs(rig.bones.jaw.position.z-neutral.z-.0024)<1e-8);
  assert.equal(rig.faceValues.blink,.35);assert.equal(rig.faceValues['blink.asymmetry'],.35);
  rig.apply({...state,face:{lookX:-.5}});
  assert.equal(rig.channels['eye.R'].twist,-13.5);
  assert.equal(rig.channels['eye.L'].twist,-13.5);
  assert.equal(rig.faceMotion.eyeBlinkLeft,.7);
  assert.equal(rig.faceMotion.mouthRollLower,.47);
  rig.apply({...state,face:{followExpression:false}});
  assert.deepEqual(rig.faceMotion,{});
  assert.equal(rig.faceValues.blink,0);assert.equal(rig.channels.jaw.flex,0);
  assert.deepEqual(rig.bones.jaw.position.toArray(),neutral.toArray());
});

test('el ajuste de párpados corresponde a la piel activa y respeta el JSON original y la edición manual',()=>{
  const rig=createAvatarRig(T),scene=new T.Group(),mesh=new T.Mesh(new T.BufferGeometry());
  scene.userData.variant='female';scene.hasFaceSurface=true;scene.add(mesh);
  const {frame,add}=fixture();add(33,v(.02,.04,0));
  frame.face_expression={eyeBlinkLeft:.2,eyeBlinkRight:.4,eyeSquintRight:.2};
  const capture=capturePose(frame);capture.eyelidAperture={L:.055};
  const before=structuredClone(capture),state={capture,autoBlink:false};
  const left=()=>rig.faceValues.blink+rig.faceValues['blink.asymmetry'];
  const right=()=>rig.faceValues.blink-rig.faceValues['blink.asymmetry'];
  rig.apply(state);assert.ok(Math.abs(left()-.2)<1e-10);
  rig.bindScene(scene);rig.apply(state);
  assert.ok(left()>.3);assert.ok(Math.abs(right()-.4)<1e-10);
  rig.apply({...state,face:{blink:.7}});assert.equal(left(),.7);assert.equal(right(),.7);
  rig.apply({...state,faceSurface:false});assert.ok(Math.abs(left()-.2)<1e-10);
  rig.apply({...state,face:{followExpression:false}});assert.equal(left(),0);
  rig.unbindScene(scene);rig.apply(state);assert.ok(Math.abs(left()-.2)<1e-10);
  assert.deepEqual(capture,before);
});

test('la expresión por lado conserva centro, edición manual, falta de observación y pesos de animación',()=>{
  const rig=createAvatarRig(T),g=new T.BufferGeometry(),scene=new T.Group();
  g.setAttribute('position',new T.Float32BufferAttribute([-.03,0,0,0,0,0,.03,0,0],3));
  g.morphTargetsRelative=true;
  const keys=['blink','brow','smile'];
  g.morphAttributes.position=keys.map(name=>{
    const a=new T.Float32BufferAttribute([0,.01,0,0,.01,0,0,.01,0],3);a.name=name;return a;
  });
  const mesh=new T.Mesh(g);scene.add(mesh);rig.bindScene(scene);
  assert.equal(mesh.morphTargetDictionary['blink.asymmetry'],undefined);
  rig.unbindScene(scene);scene.userData.variant='male';rig.bindScene(scene);
  assert.equal(mesh.morphTargetInfluences.length,6);
  rig.unbindScene(scene);rig.bindScene(scene);
  assert.equal(mesh.morphTargetInfluences.length,6);
  const {frame,add}=fixture();add(33,v(.02,.04,0));
  for(const side of ['Left','Right']){
    const other=side==='Left'?'Right':'Left';
    frame.face_expression={};
    for(const k of ['eyeBlink','browOuterUp','mouthSmile']){
      frame.face_expression[k+side]=.9;frame.face_expression[k+other]=.1;
    }
    const capture=capturePose(frame),state={capture,face:capture.face,autoBlink:false};
    rig.apply(state);
    const signed=(side==='Left'?1:-1)*.4;
    for(const key of keys){
      assert.equal(mesh.morphTargetInfluences[mesh.morphTargetDictionary[key]],.5);
      assert.equal(mesh.morphTargetInfluences[mesh.morphTargetDictionary[key+'.asymmetry']],signed);
    }
    assert.ok(Math.abs(mesh.getVertexPosition(1,v()).y-.015)<1e-8);
    assert.ok(Math.abs(mesh.getVertexPosition(side==='Left'?2:0,v()).y-.027)<1e-8);
    assert.ok(Math.abs(mesh.getVertexPosition(side==='Left'?0:2,v()).y-.003)<1e-8);
    const clip=bakeAvatarClip(T,rig,scene,{...state,movement:'breathe'},{fps:8});
    const track=clip.tracks.find(t=>t.name.endsWith('.morphTargetInfluences'));
    assert.ok(Math.abs(track.values[mesh.morphTargetDictionary['blink.asymmetry']]-signed)<1e-6);
    rig.apply({...state,face:{...state.face,blink:.85}});
    assert.equal(rig.faceValues['blink.asymmetry'],0);
    rig.apply({...state,capture:{...capture,support:[0,0,0,0]}});
    for(const key of keys)assert.equal(rig.faceValues[key+'.asymmetry'],0);
  }
});
