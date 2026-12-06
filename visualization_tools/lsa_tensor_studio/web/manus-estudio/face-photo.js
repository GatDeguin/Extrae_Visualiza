import * as THREE from '../vendor/three/three.module.min.js';

const FACE_POINTS = 468;
const DYNAMIC = THREE.DynamicDrawUsage;
const assets = new URL('./assets/', import.meta.url);
let photoCache, reliefCache;

export function decodeFaceUV(buffer, count = 478) {
  if (buffer.byteLength !== FACE_POINTS * 4 || count < FACE_POINTS) {
    throw new Error('Las coordenadas UV no coinciden con el modelo de rostro.');
  }
  const packed = new DataView(buffer);
  const uv = new Float32Array(count * 2).fill(.5);
  for (let i = 0; i < FACE_POINTS * 2; i++) uv[i] = packed.getUint16(i * 2, true) / 65535;
  return uv;
}

export async function loadFacePhoto(detailed) {
  if (!photoCache) {
    const loader = new THREE.TextureLoader();
    const load = name => loader.loadAsync(new URL(name, assets).href);
    photoCache = Promise.allSettled([
      fetch(new URL('rostro-uv.bin', assets)).then(response => {
        if (!response.ok) throw new Error(`UV de rostro HTTP ${response.status}`);
        return response.arrayBuffer();
      }).then(buffer => decodeFaceUV(buffer)),
      load('rostro-albedo.webp'),
    ]).then(([uv, albedo]) => {
      if (uv.status !== 'fulfilled' || albedo.status !== 'fulfilled') {
        albedo.value?.dispose();
        photoCache = undefined;
        return null;
      }
      albedo.value.colorSpace = THREE.SRGBColorSpace;
      albedo.value.anisotropy = 4;
      return {uv: uv.value, albedo: albedo.value};
    });
  }
  if (detailed && !reliefCache) {
    reliefCache = new THREE.TextureLoader().loadAsync(new URL('rostro-relieve.webp',assets).href).then(texture=>{
      texture.colorSpace=THREE.NoColorSpace;
      texture.anisotropy=2;
      return texture;
    }).catch(()=>{
      reliefCache = undefined;
      return null;
    });
  }
  const [photo,relief]=await Promise.all([photoCache,detailed ? reliefCache : null]);
  return photo && {...photo,relief};
}

export function installFacePhoto(surface, photo, detailed) {
  const material = surface.material;
  const uv=surface.geometry.getAttribute('uv');
  uv.array.set(photo.uv);
  uv.needsUpdate = true;
  // Keep the material instance and its contact shader. Skin tone and hand
  // shadows are shared with the rest of the rig.
  material.vertexColors = false;
  material.map = photo.albedo;
  if (detailed && photo.relief) {
    material.bumpMap = photo.relief;
    material.bumpScale = .00048;
    material.roughnessMap = photo.relief;
    material.roughness = .94;
  } else material.roughness = .59;
  if (material.isMeshPhysicalMaterial) {
    material.clearcoat = .035;
    material.specularIntensity = .57;
  }
  material.needsUpdate = true;
}

export function createBrowGrain() {
  const width=256,height=40;
  const pixels=new Uint8Array(width*height*4);
  const smooth=THREE.MathUtils.smoothstep;
  for(let y=0;y<height;y++) {
    const v=y/(height-1), rim=Math.abs(2*v-1);
    for(let x=0;x<width;x++){
      const u=x/(width-1);
      const flow=2*Math.PI*(47*u-(9-7*u)*v+.19*Math.sin(63*u));
      const fiber=smooth(.5+.5*Math.cos(flow+.58*Math.sin(flow*.43)),.16,.91);
      const edge=1-smooth(rim,.50+.27*fiber,.97);
      const tuft=smooth(u,.01,.10)*(1-smooth(u,.88,.995));
      const i=4*(y*width+x);
      pixels[i]=Math.round(232+23*fiber);
      pixels[i+1]=Math.round(226+25*fiber);
      pixels[i+2]=Math.round(219+27*fiber);
      pixels[i+3]=Math.round(255*edge*tuft*(.76+.24*fiber));
    }
  }
  const texture=new THREE.DataTexture(pixels,width,height);
  texture.name='Cejas · fibras';
  texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.magFilter=THREE.LinearFilter;
  texture.generateMipmaps=true;
  texture.needsUpdate=true;
  return texture;
}

export function installBrowGrain(part,texture) {
  const {object,template}=part, ranges=new Map();
  const key=i=>Math.round(template.getY(i)*10000);
  for(let i=0;i<template.count;i++){
    const level=key(i);
    ranges.set(level,Math.max(ranges.get(level)??0,Math.abs(template.getX(i))));
  }
  const uv=new Float32Array(template.count*2);
  for(let i=0;i<template.count;i++){
    uv[2*i]=template.getY(i);
    const radius=Math.max(ranges.get(key(i)),.0001);
    uv[2*i+1]=.5+.49*template.getX(i)/radius;
  }
  object.geometry.setAttribute('uv',new THREE.BufferAttribute(uv,2));
  object.material.map=texture;
  object.material.alphaTest=.18;
  object.material.alphaToCoverage=true;
  object.material.needsUpdate=true;
}

export function faceRefinementLayout(triangles, count, openings) {
  const edges = [], byEnds = new Map();
  function midpoint(a, b) {
    const left = Math.min(a,b), right = Math.max(a,b), key = left*count+right;
    let edge = byEnds.get(key);
    if (!edge) {
      edge = {a:left,b:right,index:count+edges.length,uses:0,
        locked:openings.has(left)||openings.has(right)};
      edges.push(edge);
      byEnds.set(key,edge);
    }
    edge.uses++;
    return edge.index;
  }
  const refined=[];
  for (const [a,b,c] of triangles) {
    const ab=midpoint(a,b), bc=midpoint(b,c), ca=midpoint(c,a);
    refined.push([a,ab,ca],[ab,b,bc],[ab,bc,ca],[ca,bc,c]);
  }
  return {edges, triangles:refined, count:count+edges.length};
}

export function createFaceRefinement(base, triangles, openings, outline) {
  const uv=base.geometry.getAttribute('uv');
  const layout=faceRefinementLayout(triangles,uv.count,openings);
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(layout.count*3),3).setUsage(DYNAMIC));
  geometry.setAttribute('normal',new THREE.BufferAttribute(new Float32Array(layout.count*3),3).setUsage(DYNAMIC));
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(layout.triangles.length*3),1).setUsage(DYNAMIC));
  const coords=new Float32Array(layout.count*2);
  coords.set(uv.array);
  for (const edge of layout.edges) {
    coords[edge.index*2]=(uv.getX(edge.a)+uv.getX(edge.b))*.5;
    coords[edge.index*2+1]=(uv.getY(edge.a)+uv.getY(edge.b))*.5;
  }
  geometry.setAttribute('uv',new THREE.BufferAttribute(coords,2));
  const surface=new THREE.Mesh(geometry,base.material);
  surface.frustumCulled=false;
  surface.visible=false;
  surface.name='Rostro · superficie refinada';
  base.parent.add(surface);
  const vertices=new Array(layout.count);
  const pool=layout.edges.map(()=>new THREE.Vector3());
  const outlines=new Set(outline);
  const n0=new THREE.Vector3(),n1=new THREE.Vector3(),edgeVector=new THREE.Vector3();
  return {surface, update(face, setSurface) {
    const normals=base.geometry.getAttribute('normal');
    for(let i=0;i<uv.count;i++)vertices[i]=face[i];
    for(const [i,edge] of layout.edges.entries()){
      const a=face[edge.a],b=face[edge.b];
      let point=null;
      if (a && b) {
        point=pool[i].lerpVectors(a,b,.5);
        if (edge.uses===2 && !edge.locked) {
          n0.fromBufferAttribute(normals,edge.a);
          n1.fromBufferAttribute(normals,edge.b);
          edgeVector.subVectors(b,a);
          const length=edgeVector.length();
          const bend=THREE.MathUtils.clamp((n1.dot(edgeVector)-n0.dot(edgeVector))*.125,-.09*length,.09*length);
          point.addScaledVector(n0.add(n1).normalize(),bend);
        }
      }
      vertices[edge.index]=point;
    }
    setSurface(surface,vertices,layout.triangles);
    const detailNormals=geometry.getAttribute('normal');
    for(const i of outlines) {
      if (face[i]) detailNormals.setXYZ(i,normals.getX(i),normals.getY(i),normals.getZ(i));
    }
    for(const {a,b,index,uses} of layout.edges) {
      if (uses!==1 || !vertices[index] || !outlines.has(a) || !outlines.has(b)) continue;
      n0.fromBufferAttribute(normals,a).add(n1.fromBufferAttribute(normals,b)).normalize();
      detailNormals.setXYZ(index,n0.x,n0.y,n0.z);
    }
    detailNormals.needsUpdate=true;
  }};
}
