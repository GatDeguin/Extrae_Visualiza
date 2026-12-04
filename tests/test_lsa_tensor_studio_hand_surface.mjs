import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {DIGIT_PARTS, mountBlenderDeformer, mountBlenderDetails, readBlenderDetails, updateHandPresentation}
  from '../visualization_tools/lsa_tensor_studio/web/avatar-blender.js';
import {Group, Mesh, MeshStandardMaterial, OrthographicCamera, Vector3}
  from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {nailGeometry, prepareContact} from '../visualization_tools/lsa_tensor_studio/web/hand-surface.js';
import {applyAvatarSkinTone,avatarMaterial,installStudioLighting,updateSmoothNormals,wristAlbedo} from '../visualization_tools/lsa_tensor_studio/web/avatar-materials.js';

const binary=await readFile(new URL('../visualization_tools/lsa_tensor_studio/web/assets/avatar-blender.glb',import.meta.url));
const parts=await readBlenderDetails(binary.buffer.slice(binary.byteOffset,binary.byteOffset+binary.byteLength));
const v=(x,y,z)=>new Vector3(x,y,z);

function digitRig(name) {
  const parent=new Group(), fallback=new Mesh();
  parent.add(fallback);
  const handle=mountBlenderDeformer(parts.get(name),fallback,[-.375,3]);
  return {handle, geometry:parent.children[1].geometry};
}

function pose(y) {
  // Different arc lengths per phalanx with a straight proximal and a curled tip.
  const t=Math.max(0,y-.72)*.9;
  const center=v(0,.29*(Math.min(y,.72)+Math.sin(t)/.9),.29*(Math.cos(t)-1)/.9);
  return {center,across:v(1,0,0),axis:v(0,Math.sin(t),Math.cos(t))};
}

test('digit LOD preserves the authored stations at both ends, draw winding, and partial observations',()=>{
  for(const name of DIGIT_PARTS) {
    const {handle,geometry}=digitRig(name);
    const poses=handle.levels.map(pose);
    handle.sync(poses,1);
    const high=geometry.drawRange.count;
    handle.setDetail(20);
    const mid=geometry.drawRange.count;
    handle.setDetail(3);
    const low=geometry.drawRange.count;
    assert(low<mid && mid<high);
    const index=geometry.index.array;
    const level=i=>handle.template.getY(i);
    const centers=new Map();
    for(let i=0;i<handle.template.count;i++) {
      const y=level(i),center=centers.get(y)??{x:0,z:0,n:0};
      center.x+=handle.template.getX(i);center.z+=handle.template.getZ(i);center.n++;
      centers.set(y,center);
    }
    const socket=name==='Thumb'?.5:.125;
    const visible=new Set(index.subarray(0,low));
    for(let i=0;i<handle.template.count;i++) if (Math.abs(level(i)-socket)<1e-5 || level(i)===3) assert(visible.has(i));
    for(let i=0;i<low;i+=3) {
      const a=index[i],b=index[i+1],c=index[i+2];
      if(level(a)===level(b) && level(b)===level(c)) continue;
      const p=i=>new Vector3().fromBufferAttribute(handle.template,i);
      const A=p(a), B=p(b), C=p(c);
      const normal=B.clone().sub(A).cross(C.clone().sub(A));
      const [u,w]=A.y===B.y?[A,B]:B.y===C.y?[B,C]:[C,A];
      const center=centers.get(u.y);
      assert(normal.dot(v((u.x+w.x)/2-center.x/center.n,0,(u.z+w.z)/2-center.z/center.n))>0);
    }
    const gap=handle.levels.find(y=>y>.53 && y<.72);
    handle.sync(handle.levels.map(y=>y===gap?null:pose(y)),1);
    for(let i=0;i<geometry.drawRange.count;i+=3) {
      const ys=Array.from(index.subarray(i,i+3),level);
      assert(Math.min(...ys)>gap || Math.max(...ys)<gap);
    }
    handle.setDetail(80);
    handle.sync(poses,1);
    assert.equal(geometry.drawRange.count,high);
  }
});

test('a held digit avoids normal and position uploads and a moved ring matches full normals',()=>{
  const {handle,geometry}=digitRig('Middle');
  const poses=handle.levels.map(pose);
  handle.sync(poses,1);
  const {normal,position}=geometry.attributes,version=normal.version, pversion=position.version;
  handle.sync(poses,1);
  assert.equal(normal.version,version);
  assert.equal(position.version,pversion);
  poses[8].center.x+=.02;
  handle.sync(poses,1);
  assert.equal(normal.version,version+1);
  const reference=new Float32Array(normal.array.length);
  updateSmoothNormals(position.array,reference,geometry.index.array,geometry.drawRange.count);
  for(let i=0;i<reference.length;i++) assert(Math.abs(reference[i]-normal.array[i])<1e-6);
});

test('small palm edits preserve raw normals underneath repeatedly applied socket smoothing',()=>{
  const parent=new Group(),fallback=new Mesh();
  parent.add(fallback);
  const handle=mountBlenderDeformer(parts.get('Palm'),fallback,[0,1]);
  const geometry=parent.children[1].geometry, poses=handle.levels.map(pose);
  const seam=normals=>{normals[0]*=.75;};
  handle.sync(poses,1,false,seam);
  const {normal,position}=geometry.attributes,initial=normal.array.slice(),ver=position.version;
  handle.sync(poses,1,false,seam);
  assert.deepEqual(normal.array,initial);
  assert.equal(position.version,ver);
  poses[6].center.x+=.015;
  handle.sync(poses,1,false,seam);
  const reference=new Float32Array(normal.array.length);
  updateSmoothNormals(position.array,reference,geometry.index.array,geometry.drawRange.count);
  seam(reference);
  assert.deepEqual(normal.array,reference);
});

test('far and near plates use different actual triangle budgets and retain digit identity after masking',()=>{
  const parent=new Group();
  const anchors=Array.from({length:5},()=>{const nail=new Mesh();parent.add(nail);return nail;});
  const details=mountBlenderDetails(parts,anchors.map(anchor=>({part:'Nail',anchor})));
  const high=parent.getObjectByName('Blender Nail'),low=parent.getObjectByName('Blender Nail LOD');
  assert.equal(high.geometry.index.count/3,1436);
  assert.equal(low.geometry.index.count/3,236);
  anchors.forEach((anchor,i)=>anchor.userData.lowNail=i!==0);
  anchors[2].visible=false;
  details.sync();
  assert.equal(high.count,1);
  assert.equal(low.count,3);
  assert(high.geometry.attributes.lsaPlateShape.getX(0)<0);
  const shapes=low.geometry.attributes.lsaPlateShape;
  assert(shapes.getX(0)<shapes.getX(1) && shapes.getX(1)<shapes.getX(2));
  details.dispose();
});

function handAt(x) {
  const group=new Group(),fingers=new Group();
  group.add(fingers);
  const contact=prepareContact(), digits=[];
  const pads=contact.pads.value;
  for(let d=0;d<5;d++) {
    const nail=new Mesh();
    nail.scale.set(.015,.023,.003);
    fingers.add(nail);
    digits.push({nail});
    for(let k=0;k<3;k++) pads.set([x+.01*d,.01*k,0,.022],4*(3*d+k));
  }
  return {group,fingers,contact,digits};
}

test('joining the index shares the exact normal across both meshes under grazing light',()=>{
  const group=new Group(), palmAnchor=new Mesh(),indexAnchor=new Mesh(),contact=prepareContact();
  group.add(palmAnchor,indexAnchor);
  const palm=mountBlenderDeformer(parts.get('Palm'),palmAnchor,[0,1],false,null,contact);
  const finger=mountBlenderDeformer(parts.get('Index'),indexAnchor,[-.375,3],false,null,contact);
  const frame=(x,y)=>({center:v(x,y,0),axis:v(0,0,1),across:v(1,0,0)});
  palm.sync(palm.levels.map(t=>frame(0,t)),1,false,null,2);
  finger.sync(finger.levels.map(t=>t<.125?null:frame(.5,1+(t-.125)*.34)),1);
  const a=palm.object.geometry.attributes,b=finger.object.geometry.attributes;
  let checked=0;
  for(let j=0;j<finger.template.count;j++) {
    if(finger.template.getY(j)!==.125)continue;
    const pos=new Vector3().fromBufferAttribute(b.position,j);
    const p=contact.palmBoundary.rims[1].find(i=>pos.distanceTo(new Vector3().fromBufferAttribute(a.position,i))<1e-6);
    assert(Number.isInteger(p));
    assert(new Vector3().fromBufferAttribute(b.normal,j).distanceTo(new Vector3().fromBufferAttribute(a.normal,p))<1e-6);
    checked++;
  }
  assert.equal(checked,20);
});

test('under a reduced budget a loaded fingertip retains more presentation detail than its neighbours',()=>{
  const h=handAt(0),selection=[];
  h.motion={contacts:[{digit:1,target:'face',phase:'hold'}],activity:[0,0,0,0,0]};
  h.digits.forEach((digit,i)=>digit.authored={setDetail:(size,quality)=>selection[i]=[size,quality]});
  updateHandPresentation([h],{camera:new OrthographicCamera(),pixelsPerUnit:650,quality:.18});
  assert(selection[1][0]>1.4*selection[2][0]);
  assert.equal(selection[1][1],1);
  assert.equal(h.digits[1].nail.userData.nailQuality,1);
  assert.equal(h.digits[2].nail.userData.nailQuality,.18);
});

test('raking and soft studio presets change lamp direction and preserve exposure',()=>{
  const previous=globalThis.document;
  globalThis.document={createElement:()=>({getContext:()=>null})};
  try {
    const scene=new Group(),renderer={},lights=installStudioLighting(scene,renderer);
    const key=scene.children[1],direction=key.position.clone(),exposure=renderer.toneMappingExposure;
    lights.setPreset('raking');
    assert(Math.abs(key.position.x/key.position.z)>4);
    assert.equal(renderer.toneMappingExposure,exposure);
    lights.setPreset('studio');
    assert(key.position.equals(direction));
  } finally {
    if(previous===undefined) delete globalThis.document;
    else globalThis.document=previous;
  }
});

test('body skin follows the same wrist palette and selecting the original restores its exact color',()=>{
  const body=new Group(),skin=avatarMaterial('skin',0xcb967f),hair=avatarMaterial('hair',0x3d2c24),
    nail=avatarMaterial('nail',0xe7c4a5);
  body.add(new Mesh(undefined,skin),new Mesh(undefined,hair),new Mesh(undefined,nail),new Mesh(undefined,skin));
  const original=skin.color.clone(),hairColor=hair.color.clone(),nailColor=nail.color.clone();
  const light=wristAlbedo(0,original.clone()),dark=wristAlbedo(3,original.clone());
  applyAvatarSkinTone(body,3);applyAvatarSkinTone(body,3);
  assert(Math.abs(skin.color.r/original.r-dark.r/light.r)<1e-8);
  assert(hair.color.equals(hairColor)&&nail.color.equals(nailColor));
  applyAvatarSkinTone(body,0);assert(skin.color.equals(original));
});

test('outside shadows activate on approach, disappear after separation and honor layer visibility',()=>{
  const hands=[handAt(0),handAt(.05)];
  const camera=new OrthographicCamera();
  const faceMesh=new Mesh(undefined,new MeshStandardMaterial());
  const points=[];
  for(const [id,p] of [[234,[-.2,0,-.03]],[454,[.2,0,-.03]],[152,[0,-.2,0]],[10,[0,.2,0]],
    [1,[0,.01,0]],[205,[-.04,.02,0]],[425,[.04,.02,0]]]) points[33+id]=v(...p);
  const opts={camera,faceMesh,facePoints:points,pixelsPerUnit:210,quality:1};
  updateHandPresentation(hands,opts);
  assert(hands[0].contact.externalCount.value>15);
  const shader={uniforms:{},vertexShader:'',fragmentShader:''};
  faceMesh.material.onBeforeCompile(shader);
  assert(shader.uniforms.lsaFaceCount.value>0);
  assert(hands[0].digits.every(d=>d.nail.userData.lowNail));
  hands[1].group.visible=false;
  updateHandPresentation(hands,{...opts,facePoints:null,pixelsPerUnit:2000});
  assert.equal(hands[0].contact.externalCount.value,0);
  assert.equal(shader.uniforms.lsaFaceCount.value,0);
  assert(hands[0].digits.every(d=>!d.nail.userData.lowNail));
  hands[1]=handAt(2);
  updateHandPresentation(hands,{...opts,facePoints:null});
  assert.equal(hands[0].contact.externalCount.value,0);
  assert.equal(hands[1].contact.externalCount.value,0);
});

// Scanline extrema measure the two sides of the outer contour, through the
// joint as well as at the tip. Scan twice to include cap and edge-on views.
function contour(geometry,pixelsPerUnit,yaw,transpose) {
  const attr=geometry.attributes.position;
  const xyz=Array.from({length:attr.count},(_,i)=>{
    const x=(attr.getX(i)*Math.cos(yaw)+attr.getZ(i)*Math.sin(yaw))*pixelsPerUnit;
    const y=attr.getY(i)*pixelsPerUnit;
    return transpose?[y,x]:[x,y];
  });
  const rows=new Map(),idx=geometry.index.array;
  for(let i=0;i<Math.min(geometry.index.count,geometry.drawRange.count);i+=3) {
    const p=[xyz[idx[i]],xyz[idx[i+1]],xyz[idx[i+2]]];
    for(let k=0;k<3;k++) {
      let a=p[k],b=p[(k+1)%3];
      if(a[1]>b[1]) [a,b]=[b,a];
      for(let row=Math.ceil(a[1]*4);row<b[1]*4;row++) {
        const x=a[0]+(b[0]-a[0])*(row/4-a[1])/(b[1]-a[1]);
        const span=rows.get(row);
        if(span) {span[0]=Math.min(span[0],x);span[1]=Math.max(span[1],x);}
        else rows.set(row,[x,x]);
      }
    }
  }
  return rows;
}

function boundaryPoints(geometry,pixelsPerUnit,yaw) {
  const points=[];
  for(const transpose of [false,true]) {
    for(const [row,ends] of contour(geometry,pixelsPerUnit,yaw,transpose)) {
      for(const x of ends) points.push(transpose?[row/4,x]:[x,row/4]);
    }
  }
  return points;
}

function boundaryDistances(a,b,errors) {
  for(const [x,y] of a) {
    let best=Infinity;
    for(const [u,v] of b) best=Math.min(best,(x-u)**2+(y-v)**2);
    errors.push(Math.sqrt(best));
  }
}

test('the distant curled digit retains the high-detail outer silhouette at presentation size',t=>{
  const errors=[];
  for(const name of DIGIT_PARTS) {
    const {handle,geometry}=digitRig(name);
    handle.sync(handle.levels.map(pose),1);
    const pixelsPerUnit=9/(2*parts.get(name).userData.handFit.rootRadius);
    for(const yaw of [0,.79,1.43]) {
      handle.setDetail(80);
      const full=boundaryPoints(geometry,pixelsPerUnit,yaw);
      handle.setDetail(9);
      const reduced=boundaryPoints(geometry,pixelsPerUnit,yaw);
      boundaryDistances(full,reduced,errors);
      boundaryDistances(reduced,full,errors);
    }
  }
  errors.sort((a,b)=>a-b);
  const p95=errors[Math.floor(.95*errors.length)],mean=errors.reduce((a,b)=>a+b,0)/errors.length;
  t.diagnostic(`9 px digit diameter, 5 curled digits × 3 views, ${errors.length} boundary samples, mean ${mean.toFixed(4)} px, p95 ${p95.toFixed(4)} px, max ${errors.at(-1).toFixed(4)} px`);
  assert(p95<.4 && mean<.15 && errors.at(-1)<1);
});

test('a distant nail retains the outline of each authored plate under an oblique view',t=>{
  const nail=parts.get('Nail'),errors=[];
  for(const [arch,drop,baseTaper,tipTaper] of nail.userData.nailProfiles) {
    const pair=[false,true].map(reduced=>{
      const geometry=nailGeometry(nail.geometry,1,reduced);
      const attr=geometry.attributes.position;
      for(let i=0;i<attr.count;i++) {
        const x=attr.getX(i),y=attr.getY(i),z=attr.getZ(i),base=Math.max(0,-y),tip=Math.max(0,y);
        attr.setXYZ(i,x*(1-baseTaper*base**1.6-tipTaper*tip**1.7),1.18*y,
          .24*(z-arch*x*x-drop*tip**1.8-.1*base**3));
      }
      return geometry;
    });
    for(const yaw of [0,.8,1.45]) {
      const [full,low]=pair.map(g=>boundaryPoints(g,6,yaw));
      boundaryDistances(full,low,errors); boundaryDistances(low,full,errors);
    }
    pair.forEach(g=>g.dispose());
  }
  errors.sort((a,b)=>a-b);
  const mean=errors.reduce((a,b)=>a+b,0)/errors.length,p95=errors[Math.floor(.95*errors.length)];
  t.diagnostic(`12 px plate width, 5 profiles × 3 views, ${errors.length} contour samples, mean ${mean.toFixed(4)} px, p95 ${p95.toFixed(4)} px, max ${errors.at(-1).toFixed(4)} px`);
  assert(mean<.15 && p95<.4 && errors.at(-1)<.85);
});
