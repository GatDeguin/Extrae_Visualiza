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

// Retain local skin variation from a cheek patch. Removing the broad colour
// gradient avoids transferring facial features onto the ear or neck.
export function skinContinuationMaps(pixels, size) {
  const luma = new Float32Array(size * size);
  for (let i = 0; i < luma.length; i++) {
    const offset = i * 4;
    luma[i] = pixels[offset] * .2126 + pixels[offset + 1] * .7152 + pixels[offset + 2] * .0722;
  }
  const color = new Uint8Array(pixels.length), relief = new Uint8Array(pixels.length);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let v = y - 2; v <= y + 2; v++) {
        for (let u = x - 2; u <= x + 2; u++) {
          sum += luma[THREE.MathUtils.clamp(v, 0, size - 1) * size + THREE.MathUtils.clamp(u, 0, size - 1)];
        }
      }
      const i = y * size + x, offset = i * 4;
      const detail = THREE.MathUtils.clamp((luma[i] - sum / 25) / 9, -1, 1);
      const border = Math.min(x, y, size - 1 - x, size - 1 - y);
      const fade = THREE.MathUtils.smoothstep(border, 2, 10);
      const tint = Math.round(255 + fade * (-5.5 + detail * 5));
      const depth = Math.round(128 + fade * detail * 36);
      color.fill(tint, offset, offset + 3);
      relief.fill(depth, offset, offset + 3);
      color[offset + 3] = relief[offset + 3] = 255;
    }
  }
  return {color, relief};
}

export function createSkinContinuation(albedo, detailed) {
  const image = albedo.image;
  if (!image?.width || !image?.height || typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d', {willReadFrequently:true});
  if (!context) return null;
  let pixels;
  try {
    context.drawImage(image, image.width * .23, image.height * .44, image.width * .16, image.height * .14, 0, 0, size, size);
    pixels = context.getImageData(0, 0, size, size).data;
  } catch {
    return null;
  }
  const maps = skinContinuationMaps(pixels, size);
  function texture(data, space, name) {
    const map = new THREE.DataTexture(data, size, size);
    map.colorSpace = space;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.name = name;
    map.needsUpdate = true;
    return map;
  }
  const color = texture(maps.color, THREE.SRGBColorSpace, 'Piel lateral · albedo');
  const relief = detailed ? texture(maps.relief, THREE.NoColorSpace, 'Piel lateral · relieve') : null;
  return {color, relief, dispose() { color.dispose(); relief?.dispose(); }};
}

export function installSkinContinuation(surface, palette, uv) {
  const {geometry, material} = surface;
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  material.map = palette.color;
  material.roughness = .59;
  if (palette.relief) {
    material.bumpMap = palette.relief;
    material.bumpScale = .00031;
  }
  if (material.isMeshPhysicalMaterial) {
    material.clearcoat = .035;
    material.specularIntensity = .57;
  }
  material.needsUpdate = true;
}

export function installCraniumSkin(cranium, palette, faceUV, outline) {
  const uv = new Float32Array(cranium.steps * outline.length * 2);
  for (let row = 0; row < cranium.steps; row++) {
    for (const [index, slot] of outline.entries()) {
      const at = 2 * (row * outline.length + index);
      // Fold-free projection from the frontal chart. The first row samples
      // the neutral padded edge, where the front's atlas meets the cranium.
      uv[at] = faceUV[2 * slot];
      uv[at + 1] = row / (cranium.steps - 1);
    }
  }
  installSkinContinuation(cranium.surface, palette, uv);
}

export function installBlenderHeadSkin(ears, neck, palette) {
  const installed = new Set();
  for (const ear of ears) {
    if (installed.has(ear.geometry)) continue;
    const positions = ear.geometry.getAttribute('position');
    const uv = new Float32Array(positions.count * 2);
    for (let i = 0; i < positions.count; i++) {
      uv[2 * i] = .5 + .44 * positions.getX(i);
      uv[2 * i + 1] = .5 + .44 * positions.getY(i);
    }
    installSkinContinuation(ear, palette, uv);
    installed.add(ear.geometry);
  }
  if (!neck) return;
  const {template} = neck;
  const uv = new Float32Array(template.count * 2);
  for (let i = 0; i < template.count; i++) {
    uv[2 * i] = .5 + 2.1 * (.8 * template.getX(i) + .4 * template.getZ(i));
    uv[2 * i + 1] = template.getY(i);
  }
  installSkinContinuation(neck.object, palette, uv);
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
