import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import {GLTFLoader} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/GLTFLoader.js';
import {BufferAttribute,Quaternion,Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {bindManusHand} from '../visualization_tools/lsa_tensor_studio/web/manus-hand.js';
import {createPoseLibrary} from '../pages/manus-poses.mjs';
import {demoFrame} from '../pages/frames.mjs';
import {projectFrame} from '../visualization_tools/lsa_tensor_studio/web/model3d.js';
import {createHandReconstructor} from '../visualization_tools/lsa_tensor_studio/web/hand-reconstruction.js';

// Node verifies the actual GLB mesh, texture slots, joint weights and bind
// matrices. The browser smoke pass separately decodes and draws its JPEGs.
globalThis.self ??= globalThis;
globalThis.createImageBitmap ??= async ()=>({width:1,height:1,close(){}});
const asset=name=>new URL('../visualization_tools/lsa_tensor_studio/web/assets/manus/'+name,import.meta.url);
const v=(x,y,z)=>new Vector3(x,y,z);
async function read(side) {
  const bytes=await fs.readFile(asset(side ? 'right.glb' : 'left.glb'));
  const source=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
  return bindManusHand(source.scene,side);
}
const position=bone=>bone.getWorldPosition(new Vector3());
const close=(actual,expected)=>assert(actual.distanceTo(expected)<1e-6);
for (const side of [0,1]) test('real MANUS '+['left','right'][side]+' skin follows all 21 landmarks in extension, curl and wrist roll',async()=>{
  const rig=await read(side),rest=rig.joints.map(position),mat=rig.mesh.material;
  assert.equal(rig.mesh.skeleton.bones.length,26);assert.equal(rig.mesh.geometry.attributes.position.count,25362);
  assert.equal(rig.mesh.geometry.index.count,48832*3);assert(mat.map && mat.normalMap && mat.roughnessMap && mat.aoMap);
  const geom=rig.mesh.geometry;
  const vertex=Number(geom.index.getX(5000)),base=new Vector3().fromBufferAttribute(geom.attributes.position,vertex);
  const initial=rest.map(p=>p.clone());assert(rig.update(initial,null,null,true));close(rig.mesh.getVertexPosition(vertex,new Vector3()),base);
  const transform=new Quaternion().setFromAxisAngle(v(.9,.1,.1).normalize(),1.3),center=v(.15,-.05,.21);
  const tilted=rest.map(p=>p.clone().applyQuaternion(transform).multiplyScalar(1.25).add(center));
  assert(rig.update(tilted,null,null,true));rig.joints.forEach((b,i)=>close(position(b),tilted[i]));
  close(rig.mesh.getVertexPosition(vertex,new Vector3()),base.clone().applyQuaternion(transform).multiplyScalar(1.25).add(center));
  const pose=tilted.map(p=>p.clone());
  for(let d=0;d<5;d++) {
    const root=1+4*d;
    for(let j=1;j<4;j++) {
      const ray=tilted[root+j].clone().sub(tilted[root+j-1]);
      ray.applyAxisAngle(v(1,0,0),(.35+.36*j)*(d===0 ? -.7 : 1)).multiplyScalar(.68+.15*d);
      pose[root+j]=pose[root+j-1].clone().add(ray);
    }
  }
  assert(rig.update(pose,{digitWidth:[.8,1.1,1.2,1,.9],digitDepth:[.9,1,.8,1.1,.9],roll:[.2,.1,-.1,0,0]},null,true));
  rig.joints.forEach((b,i)=>close(position(b),pose[i]));
  for(let i=0;i<geom.attributes.position.count;i+=71)assert(rig.mesh.getVertexPosition(i,new Vector3()).toArray().every(Number.isFinite));
  assert.equal(rig.object.visible,true);rig.dispose();
});

test('partial support removes distal skin and the fingers layer restores the original indexed mesh',async()=>{
  const rig=await read(0),rest=rig.joints.map(position),geom=rig.mesh.geometry;
  const full=geom.index.count;const partial=rest.slice();partial[7]=null;
  assert(rig.update(partial,null,null,true));const cut=geom.drawRange.count;assert(cut>0 && cut<full);
  assert(rig.update(rest,null,null,false));assert(geom.drawRange.count>0 && geom.drawRange.count<cut);
  assert(rig.update(rest,null,null,true));assert.equal(geom.drawRange.count,full);
  const noWrist=rest.slice();noWrist[0]=null;assert.equal(rig.update(noWrist,null,null,true),false);assert.equal(rig.object.visible,false);
  rig.update(partial,null,null,true);
  const tier=new BufferAttribute(rig.fullIndex.array.slice(),1);tier.count=full/2;
  rig.setPresentation(tier);const tierPartial=geom.drawRange.count;assert(tierPartial<tier.count);
  tier.count=full/4;tier.needsUpdate=true;rig.setPresentation(tier);assert(geom.drawRange.count<tierPartial);
  rig.update(rest,null,null,true);assert.equal(geom.drawRange.count,tier.count);
  rig.setPresentation(null);assert.equal(geom.drawRange.count,full);
  const cuff={tangent:v(0,1,0),across:v(1,0,0),radii:[.021,.017]};
  assert(rig.update(rest,null,cuff,true));close(position(rig.joints[0]),rest[0]);
  const p=new Vector3();let low=[];
  for(let i=0;i<geom.attributes.position.count;i++) if(geom.attributes.position.getY(i)<0) low.push(rig.mesh.getVertexPosition(i,p).clone());
  assert(low.length>100);
  assert(Math.max(...low.map(p=>Math.abs(p.x)))<.023);assert(Math.max(...low.map(p=>Math.abs(p.z)))<.019);
  assert(Math.min(...low.map(p=>p.y))<0);rig.dispose();
});

test('thumb IP width changes the phalanges independently of the thenar base on both hands',async()=>{
  for(const side of [0,1]){
    const rig=await read(side),p=rig.joints.map(position);
    const measure={width:p[5].distanceTo(p[17]),digitWidth:[.7,1,1,1,1],digitDepth:[.75,1,1,1,1]};
    rig.update(p,measure,null);
    const base=rig.joints[1].matrixWorld.clone(),shaft=rig.joints[2].matrixWorld.clone();
    measure.digitWidth[0]=1.35;measure.digitDepth[0]=1.25;
    rig.update(p,measure,null);
    assert(base.equals(rig.joints[1].matrixWorld));assert(!shaft.equals(rig.joints[2].matrixWorld));
    for(let i=0;i<5;i++)close(position(rig.joints[i]),p[i]);
    rig.dispose();
  }
});

test('the authored OK sign in the live demo keeps fingertip depth and each phalanx nail axis',async()=>{
  const readJSON=async name=>JSON.parse(await fs.readFile(new URL('../pages/'+name,import.meta.url),'utf8'));
  const [poses,face]=await Promise.all([readJSON('manus-poses.json'),readJSON('canonical-face.json')]);
  const frame=demoFrame(face,3,createPoseLibrary(poses),'pinch'),source=projectFrame(frame,'avatar').positions;
  const hands=createHandReconstructor().update(frame,source);
  for(let side=0;side<2;side++){
    const rig=await read(side),h=hands[side],ref=source.slice(511+21*side,532+21*side);
    assert.equal(h.solver,'authored-landmarks');
    rig.update(h.points,h,null,true);
    for (const [i,bone] of rig.joints.entries())close(position(bone),ref[i]);
    assert(ref[4].distanceTo(ref[8])<.010);
    for(let d=0;d<5;d++){
      const i=3+4*d;
      const axial=v(0,0,1).transformDirection(rig.joints[i].matrixWorld);
      assert(axial.dot(new Vector3(...frame.hand_dorsals[side][i]))>.999);
    }
    rig.dispose();
  }
});

test('wrist exercise varies palm orientation while both elbows and wrist landmarks stay in place',async()=>{
  const json=async file=>JSON.parse(await fs.readFile(new URL('../pages/'+file,import.meta.url),'utf8'));
  const library=createPoseLibrary(await json('manus-poses.json')),face=await json('canonical-face.json');
  const frames=[0,1.5,3,4.5].map(time=>demoFrame(face,time,library,'wrist'));
  for(const side of [0,1]){
    const start=511+21*side;
    for(const f of frames){
      assert.deepEqual(f.native_xyz[13+side],frames[0].native_xyz[13+side]);
      assert.deepEqual(f.native_xyz[start],frames[0].native_xyz[start]);
      assert(Math.abs(new Vector3(...f.hand_dorsals[side][3]).length()-1)<1e-6);
    }
    assert(new Vector3(...frames[1].world.hands[side][9]).angleTo(new Vector3(...frames[3].world.hands[side][9]))>.65);
  }
});
