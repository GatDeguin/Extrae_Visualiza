import {GLTFExporter} from './vendor/exporters/GLTFExporter.js';
import {bakeAvatarClip} from './avatar-animation.js';

// Keep the animated bones and the user's selected surfaces in one export graph.
// The original imported rest armatures are deliberately absent from this graph.
export async function exportAvatar(THREE,rig,world,parts,kind,layers,state,clip,isolated){
  const complete=kind==='complete',surface=kind==='skin'||complete;
  const src=surface?parts.skin:parts.anatomy,scene=new THREE.Scene();
  const variant=parts.skin?.root.userData?.variant||'male';
  const credits=[];
  if(surface)credits.push('MakeHuman Community, CC0 1.0. Adaptación para Manus. Detalle facial derivado de Infinite, 3D Head Scan, Lee Perry-Smith / Infinite-Realities, CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/).');
  if(kind!=='skin')credits.push('BodyParts3D © The Database Center for Life Science. Modelos 4.0 (CC BY 4.0) y 3.0 (CC BY-SA 2.1 JP). Atlas combinado, registrado y adaptado por Manus bajo CC BY-SA 2.1 JP (https://creativecommons.org/licenses/by-sa/2.1/jp/).');
  scene.name=complete?'Manus_Completo':surface?'Manus_Avatar':'Manus_Anatomia';
  scene.userData={estudio:'Manus',unidad:'metro',pose:state.pose,variant,atribucion:credits.join(' ')};
  if(src.root.userData)scene.userData.fuente={...src.root.userData};
  const nodeMap=new Map(),clonedRig=rig.root.clone(true);
  function associate(a,b){nodeMap.set(a,b);a.children.forEach((child,i)=>associate(child,b.children[i]))}
  associate(rig.root,clonedRig);scene.add(clonedRig);
  const parentInverse=world.matrixWorld.clone().invert(),matrix=new THREE.Matrix4(),skeletons=new Map();
  const surfaceMeshes=surface?src.meshes:[],internal=complete?parts.anatomy.meshes:kind==='anatomy'?src.meshes.filter(m=>
    isolated?m===isolated.mesh:layers[m.userData.layer||m.geometry.userData.layer||m.parent?.userData?.layer]!==false):[];
  const selected=[...surfaceMeshes,...internal];
  if(!selected.length)throw Error('Elegí al menos una capa anatómica');
  const tissueSet=new Set(internal),groups={};
  if(complete)for(const [key,name] of Object.entries({surface:'Superficie',clothing:'Vestuario',anatomy:'Anatomía interna'})){
    const g=new THREE.Group();g.name=name;g.userData.layer=key;groups[key]=g;scene.add(g);
  }
  for(const m of selected){
    const copy=m.clone(false);nodeMap.set(m,copy);copy.visible=true;
    if(kind==='anatomy'&&isolated){
      const first=isolated.start*3,end=first+isolated.count*3;
      const g=new THREE.BufferGeometry();for(const [key,attr] of Object.entries(m.geometry.attributes))g.setAttribute(key,attr);
      g.setIndex(new THREE.BufferAttribute(m.geometry.index.array.slice(first,end),1));copy.geometry=g;copy.name=isolated.name;
      const {mesh,id,...info}=isolated;copy.userData={...m.userData,structures:[{...info,start:0}]};
    }
    matrix.multiplyMatrices(parentInverse,m.matrixWorld).decompose(copy.position,copy.quaternion,copy.scale);
    if(m.isSkinnedMesh){
      let skeleton=skeletons.get(m.skeleton);
      if(!skeleton){
        const bones=m.skeleton.bones.map(b=>nodeMap.get(b));if(bones.some(b=>!b))throw Error('La estructura del modelo está incompleta');
        skeleton=new THREE.Skeleton(bones,m.skeleton.boneInverses.map(mat=>mat.clone()));skeletons.set(m.skeleton,skeleton);
      }
      copy.bind(skeleton,m.bindMatrix);
    }
    if(m.morphTargetInfluences)copy.morphTargetInfluences=m.morphTargetInfluences.slice();
    const group=tissueSet.has(m)?'anatomy':m.userData.category==='clothing'?'clothing':'surface';
    (groups[group]||scene).add(copy);
  }
  scene.updateMatrixWorld(true);
  const animations=complete?['breathe','walk','wave','squat'].map(movement=>
    bakeAvatarClip(THREE,rig,src.root,{...state,capture:null,pose:'neutral',movement},{nodeMap,fps:24})):
    clip?[bakeAvatarClip(THREE,rig,src.root,{...state,movement:clip},{nodeMap,fps:24,startTime:state.time})]:[];
  const buffer=await new GLTFExporter().parseAsync(scene,{binary:true,trs:true,onlyVisible:true,animations});
  return new Blob([buffer],{type:'model/gltf-binary'});
}
