import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {register} from 'node:module';
import * as T from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {bindJointTissue} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/joint-tissue.js';

const studio=new URL('../visualization_tools/lsa_tensor_studio/web/manus-estudio/',import.meta.url);
const three=new URL('vendor/three.module.min.js',studio).href;
register('data:text/javascript,'+encodeURIComponent(
  'export function resolve(spec,ctx,next){return spec==="three"?{shortCircuit:true,url:'+JSON.stringify(three)+'}:next(spec,ctx)}'
));
globalThis.self=globalThis;
globalThis.createImageBitmap=async()=>({width:1,height:1,close(){}});
const {GLTFLoader}=await import(new URL('vendor/loaders/GLTFLoader.js',studio));
async function load(file){
  const bytes=readFileSync(new URL('assets/'+file+'.glb',studio));
  return (await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'')).scene;
}

for(const variant of ['female','male'])test('el tejido de '+variant+' conserva la captura, las yemas y el vestuario originales',async t=>{
  const body=await load(variant==='female'?'avatar-female':'avatar'),outfit=await load('wardrobe-'+variant);
  const rig=createAvatarRig(T),world=new T.Group();world.add(rig.root,body,outfit);
  for(const scene of [body,outfit]){
    scene.userData.variant=variant;assert.equal(rig.bindScene(scene).missing,0);
  }
  world.updateMatrixWorld(true);
  const adjustments={'forearm.R':{flex:105},'upperArm.R':{side:46},'hand.R':{flex:52},'forearm.L':{flex:81}};
  rig.apply({pose:'study',adjustments,autoBlink:false});
  const capture={rotations:Object.fromEntries(rig.names.map(id=>[id,rig.bones[id].quaternion.toArray()])),
    channels:structuredClone(rig.channels),support:[33,0,0,0],blendshapes:{},face:{}};
  const savedCapture=JSON.stringify(capture),state={pose:'neutral',capture,face:{},autoBlink:false,contactVariant:variant};
  const skin=body.getObjectByName('Piel'),shirt=outfit.getObjectByName(variant==='female'?'Camiseta':'Camisa');
  rig.apply({...state,avoidIntersections:false});
  const snapshots=[skin,shirt].map(mesh=>{
    const {position,normal,uv}=mesh.geometry.attributes;
    return {mesh,pos:position.array.slice(),normal:normal.array.slice(),uv:uv.array.slice(),morph:[...mesh.morphTargetInfluences]};
  });
  // Measure the overlay in isolation with identical bones and existing morphs.
  for(const {mesh,pos,normal} of snapshots){
    const tissue=bindJointTissue(T,mesh,rig.bones,rig.rest),baseline=[],moved=[];
    for(let i=0;i<pos.length/3;i++)baseline.push(mesh.getVertexPosition(i,new T.Vector3()));
    tissue.apply(true);
    const {position,normal:changedNormal,skinIndex,skinWeight}=mesh.geometry.attributes,at=new T.Vector3();
    for(let i=0;i<baseline.length;i++){
      const mm=1000*mesh.getVertexPosition(i,at).distanceTo(baseline[i]);assert.ok(Number.isFinite(mm));
      if(mm>.01)moved.push(mm);
      for(let j=0;j<4;j++)if(skinWeight.getComponent(i,j)>.5&&/^(thumb|index|middle|ring|pinky)3\./.test(mesh.skeleton.bones[skinIndex.getComponent(i,j)].name))assert.ok(mm<.001);
    }
    assert.ok(moved.length>30,mesh.name);moved.sort((a,b)=>a-b);
    const peak=moved.at(-1);
    assert.ok(peak<82,mesh.name+' '+peak+' mm');
    assert.notDeepEqual(changedNormal.array,normal);
    assert.ok(changedNormal.array.every(Number.isFinite));
    t.diagnostic(mesh.name+' '+moved.length+' vértices; P95 '+moved[Math.floor(.95*moved.length)].toFixed(2)+' mm; máximo '+peak.toFixed(2)+' mm');
    tissue.restore();tissue.apply(false);
    assert.deepEqual(position.array,pos);assert.deepEqual(changedNormal.array,normal);
  }
  rig.apply({...state,avoidIntersections:true});
  const rendered=snapshots.map(({mesh})=>mesh.geometry.attributes.position.array.slice());
  for(const [i,{pos}] of snapshots.entries())assert.notDeepEqual(rendered[i],pos);
  rig.apply({...state,avoidIntersections:true});
  for(const [i,{mesh}] of snapshots.entries())assert.deepEqual(mesh.geometry.attributes.position.array,rendered[i]);
  rig.apply({...state,avoidIntersections:false});
  for(const {mesh,pos,normal,uv,morph} of snapshots){
    assert.deepEqual(mesh.geometry.attributes.position.array,pos);assert.deepEqual(mesh.geometry.attributes.normal.array,normal);
    assert.deepEqual(mesh.geometry.attributes.uv.array,uv);assert.deepEqual(mesh.morphTargetInfluences,morph);
  }
  assert.equal(JSON.stringify(capture),savedCapture);
  rig.unbindScene(body);rig.unbindScene(outfit);rig.skeleton.dispose();
});
