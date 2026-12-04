import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import {GLTFLoader} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/GLTFLoader.js';
import {OrthographicCamera,Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {bindManusHand} from '../visualization_tools/lsa_tensor_studio/web/manus-hand.js';
import {createManusLOD,manusDetailChoice,manusIndexBuilder,manusProjectedBreadth} from '../visualization_tools/lsa_tensor_studio/web/manus-lod.js';

globalThis.self ??= globalThis;
globalThis.createImageBitmap ??= async()=>({width:1,height:1,close(){}});
async function hand(side) {
  const name=side ? 'right' : 'left',url=new URL('../visualization_tools/lsa_tensor_studio/web/assets/manus/'+name+'.glb',import.meta.url);
  const bytes=await fs.readFile(url);
  const model=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
  return bindManusHand(model.scene,side);
}
const v=()=>new Vector3();
function topology(indices,positions) {
  const lookup=new Map(),edges=new Map(),weld=[];
  for(let i=0;i<positions.count;i++){
    const name=[positions.getX(i),positions.getY(i),positions.getZ(i)].map(x=>Math.round(x*1e7)).join(',');
    if(!lookup.has(name))lookup.set(name,lookup.size);weld.push(lookup.get(name));
  }
  for(let f=0;f<indices.length;f+=3)for(let j=0;j<3;j++){
    const a=weld[indices[f+j]],b=weld[indices[f+(j+1)%3]],k=Math.min(a,b)*65536+Math.max(a,b);
    const edge=edges.get(k) || {n:0,winding:0};edge.n++;edge.winding+=Math.sign(b-a);edges.set(k,edge);
  }
  return [...edges].filter(([,e])=>e.n!==2 || e.winding!==0).map(([k])=>k).sort((a,b)=>a-b);
}

test('MANUS keeps welded surfaces watertight, preserves distal and wrist triangles, and refines only active digits',async t=>{
  for(let side=0;side<2;side++){
    const asset=await hand(side),{position,skinIndex,skinWeight}=asset.mesh.geometry.attributes;
    const full=asset.fullIndex.array, build=manusIndexBuilder(asset);
    const far=build(0), mid=build(1), indexActive=build(0,2);
    t.diagnostic(`${side ? 'right':'left'} triangles: full ${full.length/3}, medium ${mid.length/3}, far ${far.length/3}, active index ${indexActive.length/3}`);
    assert(far.length<full.length*.68 && mid.length<full.length*.80 && mid.length>far.length);
    assert(indexActive.length>far.length && indexActive.length<full.length);
    const originalBoundary=topology(full,position);
    assert.deepEqual(topology(far,position),originalBoundary);
    assert.deepEqual(topology(mid,position),originalBoundary);
    assert.deepEqual(topology(indexActive,position),originalBoundary);
    const triangles=idx=>new Set(Array.from({length:idx.length/3},(_,i)=>[idx[3*i],idx[3*i+1],idx[3*i+2]].join(',')));
    const reduced=triangles(far), active=triangles(indexActive);
    const fingers=asset.mesh.skeleton.bones.map(b=>b.name);
    const protectedVertex=new Uint8Array(position.count),activeIndex=new Uint8Array(position.count);
    for(let i=0;i<position.count;i++) {
      protectedVertex[i]=position.getY(i)<.017;
      for(let k=0;k<4;k++){
        if(skinWeight.getComponent(i,k)<.12)continue;
        const bone=fingers[skinIndex.getComponent(i,k)];
        if(/distal|tip/.test(bone))protectedVertex[i]=1;
        if(bone.startsWith('index-finger-phalanx'))activeIndex[i]=1;
      }
    }
    let exact=0;
    for(let f=0;f<full.length;f+=3){
      const a=full[f],b=full[f+1],c=full[f+2],key=[a,b,c].join(',');
      if(protectedVertex[a] || protectedVertex[b] || protectedVertex[c]) {assert(reduced.has(key));exact++;}
      if(activeIndex[a] || activeIndex[b] || activeIndex[c])assert(active.has(key));
    }
    assert(exact>1000);asset.dispose();
  }
});

test('projected size, budget, loading of individual fingers and hysteresis select repeatable MANUS levels',()=>{
  assert.equal(manusDetailChoice(103,1,null,{tier:2}).tier,2);
  assert.equal(manusDetailChoice(103,1,null,{tier:1}).tier,1);
  assert.equal(manusDetailChoice(104,.4,null,{tier:1}).tier,1);
  assert.equal(manusDetailChoice(45,.4,null,{tier:0}).tier,0);
  const motion={activity:[.1,.86,.20,.15,.16],pressure:[.1,0,0,0,0]};
  assert.equal(manusDetailChoice(26,.4,motion).mask,3);
  assert.equal(manusDetailChoice(22,1,{activity:[1,1,1,1,1]}).mask,0);
});

// Rasterize the full triangle union, including the spaces between overlapping
// digits. Three samples per screen pixel give a subpixel silhouette comparison.
const sampling=3;
function silhouette(verts,idx,width,height) {
  const image=new Uint8Array(width*height);
  for(let k=0;k<idx.length;k+=3) {
    let a=verts[idx[k]],b=verts[idx[k+1]],c=verts[idx[k+2]];
    if(a[1]>b[1])[a,b]=[b,a];if(b[1]>c[1])[b,c]=[c,b];if(a[1]>b[1])[a,b]=[b,a];
    if(c[1]-a[1]<1e-9)continue;
    for(let y=Math.ceil(a[1]);y<c[1];y++){
      const p=y<b[1] ? a : b,q=y<b[1] ? b : c;
      if(q[1]===p[1])continue;
      const lo=a[0]+(c[0]-a[0])*(y-a[1])/(c[1]-a[1]),hi=p[0]+(q[0]-p[0])*(y-p[1])/(q[1]-p[1]);
      image.fill(1,y*width+Math.ceil(Math.min(lo,hi)),y*width+1+Math.floor(Math.max(lo,hi)));
    }
  }
  const border=[];
  for(let i=width;i<image.length-width;i++)
    if(image[i] && (!image[i-1] || !image[i+1] || !image[i-width] || !image[i+width]))border.push(i);
  return border;
}

function distances(a,b,w,errors) {
  const boundary=new Set(b);
  for(const i of a) {
    let best=boundary.has(i) ? 0 : Infinity;
    for(let r=1;r<=Math.min(best,12);r++)for(let d=-r;d<=r;d++){
      if(boundary.has(i+r*w+d)||boundary.has(i-r*w+d)||boundary.has(i+d*w+r)||boundary.has(i+d*w-r))
        best=Math.min(best,Math.hypot(d,r));
    }
    errors.push(best/sampling);
  }
}

test('both MANUS hands retain their projected outline at mobile display sizes in open and flexed poses',async t=>{
  const errors={30:[],70:[]}, camera=new OrthographicCamera(-1,1,1,-1,.01,20);
  for(let side=0;side<2;side++){
    const asset=await hand(side),presentation=createManusLOD(asset),full=asset.fullIndex.array;
    const rest=asset.joints.map(b=>b.getWorldPosition(v()));
    const curved=rest.map(p=>p.clone());
    for(let d=0;d<5;d++)for(let j=1;j<4;j++) {
      const i=1+4*d+j,ray=rest[i].clone().sub(rest[i-1]);
      curved[i]=curved[i-1].clone().add(ray.applyAxisAngle(new Vector3(1,0,0),(.22+.38*j)*(d===0 ? -.6 : 1)));
    }
    for(const pose of [rest,curved]){
      asset.update(pose,null,null,true);
      const skinned=Array.from({length:asset.mesh.geometry.attributes.position.count},(_,i)=>asset.mesh.getVertexPosition(i,v()));
      for(const yaw of [0,.82,1.48]) {
        camera.position.set(Math.sin(yaw),0,Math.cos(yaw));camera.lookAt(0,0,0);camera.updateMatrixWorld();
        for(const pixels of [30,70,160]){
          const scale=pixels/manusProjectedBreadth(asset,camera,1);
          presentation.update(camera,scale,.75,null);
          const index=asset.mesh.geometry.index;
          if(pixels===160){assert.equal(index,asset.fullIndex);continue;}
          assert(index.count<asset.fullIndex.count);
          const xy=skinned.map(p=>[(p.x*Math.cos(yaw)-p.z*Math.sin(yaw))*scale*sampling,p.y*scale*sampling]);
          const minX=Math.floor(Math.min(...xy.map(p=>p[0])))-3,minY=Math.floor(Math.min(...xy.map(p=>p[1])))-3;
          const width=Math.ceil(Math.max(...xy.map(p=>p[0])))-minX+4,height=Math.ceil(Math.max(...xy.map(p=>p[1])))-minY+4;
          for(const p of xy){p[0]-=minX;p[1]-=minY;}
          const ref=silhouette(xy,full,width,height),low=silhouette(xy,index.array.subarray(0,index.count),width,height);
          distances(ref,low,width,errors[pixels]);distances(low,ref,width,errors[pixels]);
        }
      }
    }
    presentation.dispose();asset.dispose();
  }
  for(const [size,values] of Object.entries(errors)){
    values.sort((a,b)=>a-b);const p95=values[Math.floor(values.length*.95)],max=values.at(-1);
    t.diagnostic(`${size}px projected palm: ${values.length} boundary samples, mean ${(values.reduce((a,b)=>a+b,0)/values.length).toFixed(3)}px, p95 ${p95.toFixed(3)}px, max ${max.toFixed(3)}px; 160px uses the full mesh`);
    assert(p95<=.67 && max<=1.75);
  }
});
