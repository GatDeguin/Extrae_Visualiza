import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {register} from 'node:module';
import * as THREE from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {bindCharacterSurface,bindNativeSurface,nativeSurfaceWeights} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/native-surface.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {bakeAvatarClip} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-animation.js';

const studio=new URL('../visualization_tools/lsa_tensor_studio/web/manus-estudio/',import.meta.url);
const three=new URL('vendor/three.module.min.js',studio).href;
register('data:text/javascript,'+encodeURIComponent(
  'export function resolve(spec,ctx,next){return spec==="three"?{shortCircuit:true,url:'+JSON.stringify(three)+'}:next(spec,ctx)}'
));
globalThis.self=globalThis;
globalThis.createImageBitmap=async()=>({width:1,height:1,close(){}});
const {GLTFLoader}=await import(new URL('vendor/loaders/GLTFLoader.js',studio));
const {exportAvatar}=await import(new URL('avatar-export.js',studio));
globalThis.FileReader=class{
  async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend();}
};
function file(name){
  const b=readFileSync(new URL('assets/'+name,studio));
  return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);
}
function snapshot(mesh){return mesh.geometry.attributes.position.array.slice();}
function peak(mesh,rest,axis,direction,region=()=>true){
  const p=mesh.geometry.attributes.position.array;
  let max=0;
  for(let i=0;i<p.length;i+=3)if(region(rest[i],rest[i+1],rest[i+2],i/3))
    max=Math.max(max,(p[i+axis]-rest[i+axis])*direction);
  return max*1000;
}
function checkWinding(mesh,rest,label){
  const p=mesh.geometry.attributes.position.array,indices=mesh.geometry.index.array;
  const ab=new THREE.Vector3(),edge=new THREE.Vector3(),c=new THREE.Vector3(),neutral=new THREE.Vector3();
  function normal(array,a,b,k){
    c.fromArray(array,a);ab.fromArray(array,b).sub(c);edge.fromArray(array,k).sub(c);
    return ab.cross(edge);
  }
  for(let i=0;i<indices.length;i+=3){
    const a=3*indices[i],b=3*indices[i+1],k=3*indices[i+2];
    if(p[a]===rest[a]&&p[a+1]===rest[a+1]&&p[a+2]===rest[a+2]&&
       p[b]===rest[b]&&p[b+1]===rest[b+1]&&p[b+2]===rest[b+2]&&
       p[k]===rest[k]&&p[k+1]===rest[k+1]&&p[k+2]===rest[k+2])continue;
    neutral.copy(normal(rest,a,b,k));
    if(neutral.lengthSq()>1e-16)assert.ok(neutral.dot(normal(p,a,b,k))>0,label+' triángulo '+i/3);
  }
}

for(const name of ['avatar','avatar-female'])test('gestos MANUS sobre piel, pestañas y cejas de '+name,async()=>{
  const glb=file(name+'.glb'),face=file(name+'.face.bin'),body=file(name+'.surface.bin');
  const header=JSON.parse(new TextDecoder().decode(new Uint8Array(face,4,new DataView(face).getUint32(0,true))));
  assert.equal(header.source,createHash('sha256').update(new Uint8Array(glb)).digest('hex'));
  const scene=(await new GLTFLoader().parseAsync(glb,'')).scene;
  const meshes=[];scene.traverse(node=>{if(node.isMesh)meshes.push(node);});
  const skin=scene.getObjectByName('Piel'),brows=scene.getObjectByName('Cejas'),lashes=scene.getObjectByName('Pestañas');
  const saved=new Map(meshes.map(mesh=>[mesh,snapshot(mesh)])),rest=saved.get(skin);
  const head=scene.getObjectByName('head'),angle=.68;
  head.rotation.y=angle;scene.updateMatrixWorld(true);
  const apply=bindCharacterSurface(meshes,body,face);
  const targetCount=skin.morphTargetInfluences.length;
  const before=new THREE.Vector3(),after=new THREE.Vector3(),expected=new THREE.Vector3(),up=new THREE.Vector3(0,1,0);
  const bodyKeys=header.meshes.find(s=>s.mesh==='Piel').channels;
  assert.equal(bodyKeys.length,28);
  for(const [key] of bodyKeys){
    apply({[key]:1});
    checkWinding(skin,rest,key);
    const current=skin.geometry.attributes.position.array,side=key.endsWith('Left')?1:key.endsWith('Right')?-1:0;
    let moved=0;
    for(let i=0;i<rest.length;i+=3){
      if(rest[i]===current[i]&&rest[i+1]===current[i+1]&&rest[i+2]===current[i+2])continue;
      assert.ok(rest[i+1]>1.53&&rest[i+2]>.085,key+' fuera del rostro');
      if(side&&!/^mouth(Left|Right)$/.test(key))assert.ok(side*rest[i]>-.006,key+' lado opuesto');
      moved++;
    }
    assert.ok(moved>150,key);
  }
  for(const [side,sign] of [['Left',1],['Right',-1]]){
    const medial=x=>sign*x>.010&&sign*x<.023,lateral=x=>sign*x>.040;
    for(const mesh of [skin,brows]){
      const original=saved.get(mesh);
      apply({['browInnerUp'+side]:1});
      assert.ok(peak(mesh,original,1,1,medial)>5.8&&peak(mesh,original,1,1,lateral)<2.0);
      apply({['browOuterUp'+side]:1});
      assert.ok(peak(mesh,original,1,1,lateral)>5.8&&peak(mesh,original,1,1,medial)<2.0);
      apply({['browDown'+side]:1});
      assert.ok(peak(mesh,original,1,-1,medial)>4.4);
    }
    for(const mesh of [skin,lashes]){
      const original=saved.get(mesh),upper=(x,y)=>sign*x>.024&&sign*x<.039&&y>1.650;
      const lower=(x,y)=>sign*x>.024&&sign*x<.039&&y<1.647;
      apply({['eyeWide'+side]:1});
      assert.ok(peak(mesh,original,1,1,upper)>2.6&&peak(mesh,original,1,-1,lower)>.85);
      apply({['eyeSquint'+side]:1});
      assert.ok(peak(mesh,original,1,-1,upper)>1.25&&peak(mesh,original,1,1,lower)>2.5);
    }
    for(const [key,axis,signOfDelta,min] of [
      ['mouthUpperUp',1,1,6],['mouthLowerDown',1,-1,6],['mouthFrown',1,-1,6],
      ['mouthStretch',0,sign,7],['mouthPress',2,-1,1.3],['noseSneer',1,1,2.7]
    ]){
      apply({[key+side]:1});assert.ok(peak(skin,rest,axis,signOfDelta,x=>sign*x>.004)>min,key);
    }
  }
  apply({mouthPucker:1});
  assert.ok(peak(skin,rest,2,1)>7&&peak(skin,rest,0,-1,x=>x>.015)>4);
  apply({mouthFunnel:1});
  assert.ok(peak(skin,rest,1,1)>2&&peak(skin,rest,1,-1)>3&&peak(skin,rest,2,1)>4);
  apply({cheekPuff:1});
  assert.ok(peak(skin,rest,0,1,x=>x>.03)>4.5&&peak(skin,rest,0,-1,x=>x<-.03)>4.5);
  apply({});skin.getVertexPosition(474,before);
  apply({mouthLeft:1});skin.getVertexPosition(474,after);
  expected.fromArray(skin.geometry.attributes.position.array,474*3)
    .sub(new THREE.Vector3().fromArray(rest,474*3)).applyAxisAngle(up,angle);
  assert.ok(expected.length()>.006&&after.sub(before).distanceTo(expected)<.00005,'gesto con cabeza girada');
  const withHands={mouthLeft:1,'opposition.L':.8};
  apply(withHands);
  for(const [mesh,original] of saved)if(mesh!==skin&&mesh!==brows&&mesh!==lashes)
    assert.deepEqual(snapshot(mesh),original,mesh.name);
  const combined=snapshot(skin),version=skin.geometry.attributes.position.version;
  apply(withHands);assert.equal(skin.geometry.attributes.position.version,version);
  apply({'opposition.L':.8});apply(withHands);assert.deepEqual(snapshot(skin),combined);
  apply({});
  for(const [mesh,original] of saved)assert.deepEqual(snapshot(mesh),original,mesh.name);
  assert.equal(skin.morphTargetInfluences.length,targetCount);
  const fallback=bindNativeSurface(skin,body);
  fallback({mouthFunnel:1});const legacy=snapshot(skin);
  assert.ok(peak(skin,rest,2,1)>1);
  fallback({pucker:.75});assert.deepEqual(snapshot(skin),legacy);
  fallback({});

  // Reopen the actual pose export. A flat test material avoids a browser
  // canvas for texture conversion; positions, morphs and skeleton are original.
  const rig=createAvatarRig(THREE),world=new THREE.Group();
  scene.userData.variant=name==='avatar'?'male':'female';
  scene.hasFaceSurface=true;scene.applySurfaceDetail=apply;
  world.add(scene,rig.root);rig.bindScene(scene);
  const state={pose:'neutral',autoBlink:false,ground:false,capture:{
    rotations:{head:new THREE.Quaternion().setFromAxisAngle(up,angle).toArray()},
    channels:{head:{}},support:[0,478,0,0],face:{},blendshapes:{},faceMotion:{mouthLeft:1,browDownLeft:.8,eyeWideRight:.65},
    eyelidAperture:{L:.045,R:.14}
  }};
  rig.apply(state);world.updateMatrixWorld(true);
  assert.ok(peak(skin,rest,0,1)>6.5);
  const blink=mesh=>mesh.morphTargetInfluences[mesh.morphTargetDictionary.blink];
  assert.ok(Math.abs(blink(skin)-blink(lashes))>.005);
  const clip=bakeAvatarClip(THREE,rig,scene,{...state,movement:'breathe'},{fps:8});
  for(const mesh of [skin,lashes]){
    const track=clip.tracks.find(t=>t.name===mesh.uuid+'.morphTargetInfluences');
    for(const key of ['blink','blink.asymmetry']){
      const i=mesh.morphTargetDictionary[key];
      assert.ok(Math.abs(track.values[i]-mesh.morphTargetInfluences[i])<1e-6);
    }
  }
  const shown=[skin,brows,lashes],samples=[474,25,40];
  const at=shown.map((mesh,i)=>mesh.getVertexPosition(samples[i],new THREE.Vector3()));
  for(const mesh of shown)mesh.material=new THREE.MeshStandardMaterial();
  const blob=await exportAvatar(THREE,rig,world,{skin:{root:scene,meshes:shown}},'skin',{},state,null);
  const reopened=(await new GLTFLoader().parseAsync(await blob.arrayBuffer(),'')).scene;
  reopened.updateMatrixWorld(true);
  for(const [i,mesh] of shown.entries()){
    const imported=reopened.getObjectByName(mesh.name);
    assert.deepEqual(snapshot(imported),snapshot(mesh));
    assert.deepEqual(imported.geometry.attributes.normal.array,mesh.geometry.attributes.normal.array);
    assert.ok(imported.getVertexPosition(samples[i],new THREE.Vector3()).distanceTo(at[i])<.00001);
    assert.deepEqual(imported.morphTargetInfluences,mesh.morphTargetInfluences);
  }
  rig.unbindScene(scene);rig.skeleton.dispose();
});

test('el mapa respeta el control efectivo del rig, el cierre de ojos y las regiones ausentes',()=>{
  const hands=[null,null],frame={face_expression:{mouthPucker:1}};
  const weights=nativeSurfaceWeights(frame,hands,{
    eyeBlinkLeft:1,eyeWideLeft:1,eyeSquintLeft:1,eyeWideRight:.8,
    browInnerUp:.6,browInnerUpLeft:.35,mouthFrownRight:.71
  });
  assert.equal(weights.eyeWideLeft,0);assert.equal(weights.eyeSquintLeft,0);assert.equal(weights.eyeWideRight,.8);
  assert.equal(weights.browInnerUpLeft,.35);assert.equal(weights.browInnerUpRight,0);
  assert.equal(nativeSurfaceWeights(frame,hands,{browInnerUp:.6}).browInnerUpRight,.6);
  assert.equal(weights.mouthFrownRight,.71);assert.equal(weights.mouthFrownLeft,0);
  assert.ok(Object.values(nativeSurfaceWeights(frame,hands,{})).every(x=>x===0));
});
