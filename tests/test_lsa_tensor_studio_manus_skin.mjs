import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {GLTFLoader} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/GLTFLoader.js';
import {Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {createManusSkin} from '../visualization_tools/lsa_tensor_studio/web/manus-skin.js';

globalThis.self??=globalThis;
globalThis.createImageBitmap??=async()=>({width:1,height:1,close(){}});
const asset=name=>new URL('../visualization_tools/lsa_tensor_studio/web/assets/manus/'+name,import.meta.url);
for(const [side,name] of ['left','right'].entries()) test('MANUS '+name+' preserves PBR maps, per-vertex thickness and directional loading',async()=>{
  const [model,thickness]=await Promise.all([readFile(asset(name+'.glb')),readFile(asset(name+'-thickness.bin'))]);
  const {scene}=await new GLTFLoader().parseAsync(model.buffer.slice(model.byteOffset,model.byteOffset+model.byteLength),'');
  let mesh;scene.traverse(n=>{if(n.isSkinnedMesh)mesh=n;});
  const original=mesh.material;
  assert.throws(()=>createManusSkin(mesh,thickness.subarray(1),side),/espesor/);
  const skin=createManusSkin(mesh,thickness,side), regions=mesh.geometry.attributes.lsaManusTissue;
  const uniforms={uniforms:{},vertexShader:'',fragmentShader:''};
  mesh.material.onBeforeCompile(uniforms);
  for(const map of ['map','normalMap','roughnessMap','metalnessMap','aoMap'])assert.equal(mesh.material[map],original[map]);
  assert.equal(regions.count,25362);
  const pads=new Array(5).fill(0),plates=new Array(5).fill(0);
  for(let i=0;i<regions.count;i++){
    assert(Math.abs(regions.getW(i)-thickness[i]/255)<1e-7);
    const digit=regions.getX(i);
    if(digit<0)continue;
    if(regions.getY(i)>.8)pads[digit]++;
    if(regions.getZ(i)>.8)plates[digit]++;
  }
  assert(pads.every(n=>n>20) && plates.every(n=>n>10));
  const p=Array.from({length:21},(_,i)=>new Vector3(.003*i,.01*i,.001));
  p[0].set(0,0,0);p[5].set(-.03,.11,0);p[9].set(0,.12,.002);p[13].set(.02,.112,.002);p[17].set(.032,.09,0);
  skin.update(p,{pressure:[0,.76,0,0,0],padNormals:[null,[0,0,-1]]});
  const {lsaPress,lsaPressWidth}=uniforms.uniforms;
  assert.deepEqual(lsaPress.value[1].toArray(),[0,0,-1,.76]);
  assert(Math.abs(lsaPressWidth.value[1]-p[5].distanceTo(p[17]))<1e-6);
  skin.update(null,null);assert(lsaPress.value.every(v=>v.w===0));
  skin.dispose();assert.equal(mesh.material,original);assert.equal(mesh.geometry.attributes.lsaManusTissue,undefined);
});
