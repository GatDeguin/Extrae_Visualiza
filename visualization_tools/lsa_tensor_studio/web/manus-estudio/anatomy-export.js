import * as THREE from 'three';
import { GLTFExporter } from './vendor/exporters/GLTFExporter.js';

/** Freeze the visible articulated tissues in wrist-local coordinates and meters. */
export async function exportAnatomyPose(anatomy,canonicalRoot){
  if(!anatomy||!canonicalRoot)throw new Error('Abrí la vista de anatomía para exportar sus capas.');
  canonicalRoot.updateWorldMatrix(true,true);
  anatomy.update();
  anatomy.group.updateWorldMatrix(true,true);
  const toWrist=canonicalRoot.matrixWorld.clone().invert();
  const transform=new THREE.Matrix4();
  const scene=new THREE.Scene();
  scene.name=anatomy.group.name;
  const geometryCopies=[],materialCopies=new Map();
  function exportMaterial(material,geometry){
    // glTF constrains COLOR_0 multipliers to [0,1]. Move the excess from
    // the striation field into the base color without changing their product.
    const colors=geometry.getAttribute('color');
    if(!colors)return material;
    let peak=1;
    for(const value of colors.array)peak=Math.max(peak,value);
    if(peak===1)return material;
    for(let i=0;i<colors.array.length;i++)colors.array[i]/=peak;
    const key=material.uuid+'_'+peak;
    if(!materialCopies.has(key)){
      const copy=material.clone();
      copy.color.multiplyScalar(peak);
      materialCopies.set(key,copy);
    }
    return materialCopies.get(key);
  }
  for(const layer of anatomy.group.children){
    if(!layer.visible)continue;
    const group=new THREE.Group();group.name=layer.name;
    layer.traverseVisible(mesh=>{
      if(!mesh.isMesh)return;
      // Rigid bones carry transforms, whereas the swept tissue vertices are
      // already in world space. This same matrix handles both representations.
      transform.multiplyMatrices(toWrist,mesh.matrixWorld);
      const geometry=mesh.geometry.clone().applyMatrix4(transform);
      geometryCopies.push(geometry);
      const snapshot=new THREE.Mesh(geometry,exportMaterial(mesh.material,geometry));
      snapshot.name=mesh.name;
      group.add(snapshot);
    });
    if(group.children.length)scene.add(group);
  }
  if(!geometryCopies.length)throw new Error('Activá al menos una capa anatómica antes de exportar.');
  try{
    const bytes=await new GLTFExporter().parseAsync(scene,{binary:true,onlyVisible:true});
    return new Blob([bytes],{type:'model/gltf-binary'});
  }finally{
    for(const geometry of geometryCopies)geometry.dispose();
    for(const material of materialCopies.values())material.dispose();
  }
}
