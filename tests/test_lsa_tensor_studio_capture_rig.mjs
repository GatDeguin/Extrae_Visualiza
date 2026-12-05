import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as T from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {capturePose,driveDetailHand,validCapture} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/lsa-capture.js';
import {createRetarget} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/studio-retarget.js';
import {initialState,poseDocument,parsePoseFile} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/studio-session.js';

const pos=b=>b.getWorldPosition(new T.Vector3());
const direction=(a,b)=>pos(b).sub(pos(a)).normalize();
const measured=(a,b)=>new T.Vector3().fromArray(b).sub(new T.Vector3().fromArray(a)).normalize();
function sample(){
  const f={width:1000,height:1000,index:8,segment_id:2,timestamp_us:400000,xy:Array(553).fill(null),
    native_xyz:Array(553).fill(null),usable:Array(553).fill(false)};
  const add=(id,x,y,z=0)=>{f.xy[id]=[x,y];f.native_xyz[id]=[x,y,z];f.usable[id]=true;};
  add(11,.64,.4);add(12,.36,.4);add(23,.6,.85);add(24,.4,.85);
  add(13,.78,.48,-.03);add(15,.74,.3,-.14);add(14,.25,.54,-.04);add(16,.3,.47,-.12);
  for(const [i,id] of [511,532].entries()){
    const s=i?-1:1,w=f.native_xyz[15+i];
    add(id,...w);
    for(let d=0;d<5;d++)for(let j=0;j<4;j++)
      add(id+1+d*4+j,w[0]+s*((d-2)*.012+j*.002),w[1]-.035-j*.014,w[2]-(j===3?.025:.002*j));
  }
  add(33+33,.45,.26);add(33+133,.48,.26);add(33+362,.52,.26);add(33+263,.55,.26);
  add(33+10,.5,.2);add(33+152,.5,.35);f.face_expression={jawOpen:.61,eyeBlinkLeft:.2,eyeBlinkRight:.4};
  return f;
}
function skeleton(file){
  const data=readFileSync(new URL('../visualization_tools/lsa_tensor_studio/web/manus-estudio/'+file,import.meta.url));
  const gltf=JSON.parse(data.subarray(20,20+data.readUInt32LE(12)));
  const joints=new Set(gltf.skins.flatMap(s=>s.joints));
  const nodes=gltf.nodes.map((n,i)=>{
    const o=joints.has(i)?new T.Bone():new T.Group();o.name=n.name??'';
    if(n.matrix)new T.Matrix4().fromArray(n.matrix).decompose(o.position,o.quaternion,o.scale);
    if(n.translation)o.position.fromArray(n.translation);
    if(n.rotation)o.quaternion.fromArray(n.rotation);
    if(n.scale)o.scale.fromArray(n.scale);
    return o;
  });
  gltf.nodes.forEach((n,i)=>n.children?.forEach(j=>nodes[i].add(nodes[j])));
  const root=new T.Group();
  gltf.scenes[gltf.scene??0].nodes.forEach(j=>root.add(nodes[j]));root.updateMatrixWorld(true);
  return {root,bones:nodes.filter(n=>n.isBone)};
}
function captureState(c){
  return {...initialState(),capture:c,face:{...c.face},autoBlink:false};
}
test('la pose conserva direcciones observadas, expresión y una copia editable que se puede reabrir',()=>{
  const f=sample(),raw=JSON.stringify(f),c=capturePose(f,'Prueba','Seña'),state=captureState(c);
  assert.ok(validCapture(c));assert.deepEqual(c.support,[8,6,21,21]);assert.equal(c.face.jaw,.61);
  assert.ok(Math.abs(c.face.blink-.3)<1e-9);assert.equal(JSON.stringify(f),raw);
  const rig=createAvatarRig(T);rig.apply(state);
  assert.ok(direction(rig.bones['forearm.L'],rig.bones['hand.L']).angleTo(new T.Vector3(-.04,.18,.11))<1e-5);
  assert.ok(direction(rig.bones['index1.R'],rig.bones['index2.R']).angleTo(measured(c.hands[1][5],c.hands[1][6]))<1e-5);
  const document=poseDocument(state,'female',null);
  assert.deepEqual(parsePoseFile(JSON.parse(JSON.stringify(document)),initialState(),'male').state.capture,c);
  const before=rig.bones['forearm.L'].quaternion.clone();
  rig.apply({...state,adjustments:{'forearm.L':{flex:12}}});assert.ok(before.angleTo(rig.bones['forearm.L'].quaternion)>.15);
  const invalid=structuredClone(document);invalid.capture.rotations.head=[0,0,0,0];
  assert.throws(()=>parsePoseFile(invalid,state,'female'));
});
test('una oclusión o un salto de segmento no arrastra dedos, rostro ni profundidad previos',()=>{
  const frame=sample();capturePose(frame);
  frame.segment_id=4;frame.usable.fill(false,511,532);frame.usable.fill(false,33,511);
  frame.usable[532+6]=false;
  const changed=capturePose(frame);
  assert.deepEqual(changed.support,[8,0,0,20]);assert.equal(changed.segment_id,4);
  assert.equal(changed.hands[0].filter(Boolean).length,0);assert.deepEqual(changed.face,{});
  assert.equal(changed.rotations['index1.L'],undefined);assert.equal(changed.rotations['index1.R'],undefined);
  assert.ok(changed.rotations['index3.R']);
  frame.native_xyz=undefined;assert.ok(validCapture(capturePose(frame)));
  frame.usable.fill(false);assert.deepEqual(capturePose(frame).rotations,{});
  assert.equal(capturePose(null),null);
});
test('las dos mallas HD originales siguen las falanges y el plano de la palma',()=>{
  const c=capturePose(sample());
  for (const [i,side] of ['left','right'].entries()){
    const {bones}=skeleton('assets/'+side+'.glb'),byName=new Map(bones.map(b=>[b.name,b]));
    driveDetailHand({bones:byName},side,c.hands[i]);
    for(const [a,b,first,last] of [
      ['wrist','middle-finger-phalanx-proximal',0,9],
      ['thumb-metacarpal','thumb-phalanx-proximal',1,2],
      ['pinky-finger-phalanx-distal','pinky-finger-tip',19,20],
    ])assert.ok(direction(byName.get(a),byName.get(b)).angleTo(measured(c.hands[i][first],c.hands[i][last]))<1e-5,side+' '+a);
  }
});
test('los cuatro rigs Rocketbox reciben el movimiento de hombros, muñecas y dedos',()=>{
  const c=capturePose(sample()),state=captureState(c),rig=createAvatarRig(T);rig.apply(state);
  for(const file of ['sophia_formal','daniel_formal','mia_smart','ethan_casual']){
    const {root,bones}=skeleton('personajes/assets/'+file+'.glb');
    const target=createRetarget(root,bones,1.75);
    target.drive(rig,state,false);
    for(const [a,b] of [['upperArm.L','forearm.L'],['forearm.R','hand.R'],['index1.L','index2.L']]){
      const error=direction(target.byId.get(a),target.byId.get(b)).angleTo(direction(rig.bones[a],rig.bones[b]));
      assert.ok(error<.001,file+' '+a+' '+T.MathUtils.radToDeg(error)+'°');
    }
  }
});

test('los cuatro personajes siguen la pose visual de contacto con una rotación de antebrazo ausente',()=>{
  const capture=capturePose(sample());
  delete capture.rotations['forearm.L'];
  const state=captureState(capture),sourceDocument=JSON.stringify(poseDocument(state,'female',null));
  const rig=createAvatarRig(T),links=[['upperArm.L','forearm.L'],['forearm.L','hand.L'],['hand.L','middle1.L']];
  for(const file of ['sophia_formal','daniel_formal','mia_smart','ethan_casual']){
    const {root,bones}=skeleton('personajes/assets/'+file+'.glb');
    const target=createRetarget(root,bones,1.75),rest=bones.map(b=>b.quaternion.clone());
    function drive(corrected){
      bones.forEach((bone,i)=>bone.quaternion.copy(rest[i]));
      rig.apply({...state,avoidIntersections:false});
      const contactRotations={};
      if(corrected){
        // Inject a known local correction after capture application to isolate
        // retargeting from the collision detector and the actor's proportions.
        for(const [i,[id]] of links.entries()){
          rig.bones[id].rotateZ([.25,-.45,.15][i]);
          contactRotations[id]=rig.bones[id].quaternion.toArray();
        }
      }
      target.drive({...rig,contactRotations},{...state,avoidIntersections:corrected},false);
      return links.map(([a,b])=>direction(target.byId.get(a),target.byId.get(b)));
    }
    const raw=drive(false),visual=drive(true);
    for(const [i,[a,b]] of links.entries()){
      assert.ok(visual[i].angleTo(direction(rig.bones[a],rig.bones[b]))<.001,file+' '+a);
      assert.ok(raw[i].angleTo(visual[i])>.01,file+' debe cambiar '+a);
    }
    assert.deepEqual(drive(false),raw);
  }
  assert.equal(JSON.stringify(poseDocument(state,'female',null)),sourceDocument);
  rig.skeleton.dispose();
});
