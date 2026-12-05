import * as THREE from 'three';
import {HandRig,DIGITS} from './kinematics.js';
import {createAtlasHandMaterial,attachHandThickness} from './skin.js';
import {createAnatomy} from './anatomy.js';
import {updateTissue} from './tissue.js';
import {capturedSurfaceCues,applyCapturedRoll} from './capture-surface.js';
import {bindNativeSurface,nativeSurfaceWeights} from './native-surface.js';
import {resolvedHand} from './studio-hands.js';
import {driveDetailHand} from './lsa-capture.js';

const asset=name=>new URL('./assets/'+name,import.meta.url).href;
const layerKeys={'Huesos':'bones','Tendones':'tendons','Músculos':'muscles'};
let poses;
function loadPoses(){
  if(!poses)poses=fetch(asset('poses.json')).then(r=>{if(!r.ok)throw Error('No se pudieron leer las poses.');return r.json();}).catch(e=>{poses=null;throw e;});
  return poses;
}
async function texture(name,colorSpace){
  const url=asset(name),response=await fetch(url);
  if(!response.ok)throw Error('No se pudo abrir '+name);
  let map;
  if(typeof createImageBitmap==='function'){
    const image=await createImageBitmap(await response.blob(),{imageOrientation:'none',premultiplyAlpha:'none'});
    map=new THREE.Texture(image);map.needsUpdate=true;
  }else map=await new THREE.TextureLoader().loadAsync(url);
  map.flipY=false;map.colorSpace=colorSpace;return map;
}
const Y=new THREE.Vector3(0,0,1);
function mapName(id,side){
  if(typeof id!=='string'||id.slice(-2)!==(side==='left'?'.L':'.R'))return null;
  const base=id.slice(0,-2);if(base==='hand')return 'wrist';
  const f=/^(thumb|index|middle|ring|pinky)(Meta|[123]|Tip)$/.exec(base);if(!f)return null;
  const names=f[1]==='thumb'?['','metacarpal','phalanx-proximal','phalanx-distal']:['','phalanx-proximal','phalanx-intermediate','phalanx-distal'];
  return (f[1]==='thumb'?'thumb':f[1]+'-finger')+'-'+(f[2]==='Meta'?'metacarpal':f[2]==='Tip'?'tip':names[+f[2]]);
}
// This asset has its own calibrated bind pose and per-vertex tissue correctives.
// The entire detailed view lives in the caller's Three scene and uses its camera,
// renderer, lighting and export controls. Coordinates are wrist-local metres.
export async function createHandDetail({loader,renderer,side}){
  if(!['left','right'].includes(side))throw Error('Lado de mano no válido.');
  const [gltf,table,dark,zones,thickness,shape]=await Promise.all([
    loader.loadAsync(asset(side+'.glb')),loadPoses(),texture('skin-dark.jpg',THREE.SRGBColorSpace),
    texture('tissue-zones.png',THREE.NoColorSpace),fetch(asset(side+'-thickness.bin')).then(r=>{if(!r.ok)throw Error('Falta el mapa de espesores de mano.');return r.arrayBuffer();}),
    fetch(asset(side+'.surface.bin')).then(r=>{if(!r.ok)throw Error('Falta el detalle de la mano.');return r.arrayBuffer();})
  ]);
  const root=new THREE.Group(),hand=gltf.scene,skinMeshes=[];
  root.name=side==='left'?'Detalle_mano_izquierda':'Detalle_mano_derecha';root.add(hand);
  const originals=new Set(),textures=new Set([dark,zones]),skeletons=new Set();
  hand.traverse(m=>{
    if(!m.isSkinnedMesh)return;
    originals.add(m.material);skeletons.add(m.skeleton);skinMeshes.push(m);
    for(const t of Object.values(m.material))if(t?.isTexture)textures.add(t);
    attachHandThickness(THREE,m.geometry,thickness);
  });
  const toneDefault=1,skin=createAtlasHandMaterial(THREE,skinMeshes[0].material,dark,{tone:toneDefault,zones,microDetail:!!renderer?.isWebGLRenderer});
  skinMeshes.forEach(m=>{m.frustumCulled=false;m.material=skin.skin;m.castShadow=true;m.receiveShadow=true;});
  const rig=new HandRig(hand,table[side]);const turn=new THREE.Quaternion(),baseNormal=skin.skin.normalScale.clone();
  const surface=bindNativeSurface(skinMeshes[0],shape);
  const layers={bones:true,tendons:true,muscles:true};let anatomy=null,items=[],selected=null,mode='skin',tone=toneDefault;
  let lastPose='',lastCapture=null,lastSurfaceFrame=null,surfaceStatus='';
  const distal=DIGITS.map(d=>{
    const prefix=d==='thumb'?d:d+'-finger';
    const bone=rig.bones.get(prefix+'-phalanx-distal'),tip=rig.bones.get(prefix+'-tip');
    if(!bone||tip?.parent!==bone)return null;
    // In local space T*R*S puts this vector on the exact bone-to-tip axis.
    const axis=tip.position.clone().multiply(bone.scale);
    return axis.lengthSq()>1e-12?{bone,axis:axis.normalize()}:null;
  });
  const sideDefault=body=>({female:2,male:0,sophia:1,daniel:1,mia:2,ethan:1}[body]??1);
  function ensureAnatomy(){
    if(anatomy)return;
    root.updateWorldMatrix(true,true);anatomy=createAnatomy(rig,side);root.add(anatomy.group);
    for(const layer of anatomy.group.children)for(const mesh of layer.children){
      if(mesh.isMesh)items.push({id:items.length,name:mesh.name,layer:layerKeys[layer.name],mesh});
    }
    anatomy.setLayers(layers);anatomy.group.visible=mode==='anatomy';
  }
  function applyState(state={},channels=null){
    const h=resolvedHand(state.hands,side,state,channels),key=JSON.stringify([h.preset,h.overrides,h.spread]);
    const nextTone=h.tone??(Number.isInteger(state.characterTone)?Math.min(3,Math.max(0,state.characterTone)):sideDefault(state.variant||state.actor||state.character));
    if(nextTone!==tone){tone=nextTone;skin.setTone(tone);}
    const capture=state.hands?.[side]?.enabled?null:state.capture;
    const frame=capture?state.handSurfaceFrame:null;
    if(key===lastPose && capture===lastCapture&&frame===lastSurfaceFrame)return;
    lastPose=key;lastCapture=capture;lastSurfaceFrame=frame;
    rig.apply(capture?'straight':h.preset,capture?null:h.overrides);
    const mirror=side==='right'?1:-1;
    for(const [bone,id] of rig.jointMap)if(!capture&&id.joint===0&&h.spread[id.digit]&&(bone.name==='thumb-metacarpal'||bone.name.endsWith('phalanx-proximal'))){
      bone.quaternion.premultiply(turn.setFromAxisAngle(Y,mirror*THREE.MathUtils.degToRad(h.spread[id.digit])));
    }
    if(capture)driveDetailHand(rig,side,capture.hands[side==='left'?0:1]);
    const cues=capturedSurfaceCues(frame,side);
    surface(nativeSurfaceWeights(null,side==='left'?[cues,null]:[null,cues]));
    const turns=applyCapturedRoll(distal,cues,turn);
    const lift=updateTissue(skinMeshes,rig,h.preset,h.overrides,h.spread,cues?.opposition);
    const changes=[];
    if(lift>1e-5)changes.push('oposición del pulgar');
    if(turns)changes.push('giro distal en '+turns+'/5 dedos');
    surfaceStatus=!frame?'':changes.length?'Superficie HD estimada · '+changes.join(' · '):
      cues?'Superficie HD · sin ajuste en este cuadro':'Superficie HD · sin derivada con soporte suficiente';
    root.updateWorldMatrix(true,true);skeletons.forEach(s=>s.update());anatomy?.update();
  }
  function setMode(next){
    mode=next;hand.visible=mode!=='anatomy';
    if(mode==='anatomy')ensureAnatomy();
    if(anatomy){anatomy.group.visible=mode==='anatomy';anatomy.update();}
  }
  function visibleMeshList(){
    const list=[];root.traverseVisible(m=>{if(m.isMesh)list.push(m);});return list;
  }
  // Bone positions give an inexpensive posed bounding box for mobile scrubbing.
  const box=new THREE.Box3(),point=new THREE.Vector3(),measure=new THREE.Vector3();
  function bounds(){
    if(selected){const m=items[selected.id]?.mesh;if(m){m.geometry.computeBoundingBox();return box.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld);}}
    box.makeEmpty();for(const b of rig.bones.values())box.expandByPoint(b.getWorldPosition(point));return box.expandByScalar(.012);
  }
  function showLayer(key,show){if(!(key in layers))return;releaseStructure();layers[key]=!!show;anatomy?.setLayers(layers);anatomy?.update();}
  function isolateStructure(id){
    ensureAnatomy();const item=items.find(x=>x.id===id);if(!item)return;
    selected=item;anatomy.setLayers({bones:true,muscles:true,tendons:true});for(const s of items)s.mesh.visible=s===item;anatomy.update();
  }
  function releaseStructure(){if(!selected)return;selected=null;for(const s of items)s.mesh.visible=true;anatomy.setLayers(layers);anatomy.update();}
  function pickStructure(ray){
    if(mode!=='anatomy')return null;
    const hit=ray.intersectObjects(visibleMeshList(),false)[0];return hit?items.find(x=>x.mesh===hit.object)||null:null;
  }
  function pickJoint(ray){
    let best=null,dist=.008;
    for(const [bone,id] of rig.jointMap){const pos=bone.getWorldPosition(point),gap=ray.ray.distanceToPoint(pos);if(gap<dist){best={...id};dist=gap;}}
    return best;
  }
  async function exportModel(kind){
    if(kind==='anatomy'){
      ensureAnatomy();anatomy.update();const {exportAnatomyPose}=await import('./anatomy-export.js');return exportAnatomyPose(anatomy,hand);
    }
    const [{GLTFExporter},{clone}]=await Promise.all([import('./vendor/exporters/GLTFExporter.js'),import('./vendor/utils/SkeletonUtils.js')]);
    const obj=clone(hand);obj.visible=true;obj.position.set(0,0,0);obj.updateMatrixWorld(true);
    obj.traverse(m=>{if(m.isSkinnedMesh){m.visible=true;m.material=skin.skin;}});
    obj.userData={...hand.userData,estudio:'Manus',lado:side,unidad:'metro'};
    const buffer=await new GLTFExporter().parseAsync(obj,{binary:true,trs:true,onlyVisible:true});return new Blob([buffer],{type:'model/gltf-binary'});
  }
  function dispose(){
    anatomy?.dispose();root.removeFromParent();skin.dispose();
    const geometry=new Set(skinMeshes.map(m=>m.geometry)),images=new Set();
    for(const geo of geometry)geo.dispose();for(const mat of originals)mat.dispose();
    for(const t of textures){const img=t.source?.data;if(img)images.add(img);t.dispose();}
    for(const img of images)img.close?.();for(const sk of skeletons)sk.dispose();root.clear();
  }
  rig.apply('rest');root.updateWorldMatrix(true,true);
  return {root,meshes:visibleMeshList,applyState,setMode,showLayer,surfaceStatus:()=>surfaceStatus,structures(){ensureAnatomy();return items;},isolateStructure,releaseStructure,pickJoint,pickStructure,exportModel,dispose,
    jointWorld(id,target=new THREE.Vector3()){const bone=rig.bones.get(mapName(id,side));return bone?bone.getWorldPosition(target):null;},
    center(target=new THREE.Vector3()){return bounds().getCenter(target);},span(){const size=bounds().getSize(measure);return Math.max(.018,size.x,size.y,size.z);},
    setFinish:skin.setFinish,setStudio({detail=1}={}){skin.skin.normalScale.copy(baseNormal).multiplyScalar(detail);}};
}
