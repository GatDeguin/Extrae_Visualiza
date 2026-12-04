import * as T from 'three';
import {clone as cloneSkin} from './vendor/utils/SkeletonUtils.js';
import {createAvatarRig} from './avatar-rig.js';
import {MODELS,OUTFITS,EXPRESSIONS} from './personajes/contract.mjs';
import {createRetarget} from './studio-retarget.js';
import {createCharacterAnatomy} from './studio-character-anatomy.js';

const clamp=T.MathUtils.clamp, clothingNames=new Set(Object.values(OUTFITS).flat());
const outfits={original:'Original',formal:'Formal',shirt:'Camisa',tee:'Remera'};
const movements={breathe:['Respiración',4.65],walk:['Marcha en el lugar',1.19],wave:['Saludo',1.18],squat:['Sentadilla',3.5]};
const faceLinks={blink:['eyeBlinkLeft','eyeBlinkRight','blink'],smile:['mouthSmileLeft','mouthSmileRight','smile'],brow:['browInnerUp','browOuterUpLeft','browOuterUpRight','brow'],jaw:['jawOpen'],lookX:['eyeLookInLeft','eyeLookOutLeft'],lookY:['eyeLookUpLeft','eyeLookDownLeft']};
function texNormal(kind,anisotropy){
  const n=128,c=document.createElement('canvas');c.width=c.height=n;
  const ctx=c.getContext('2d'),pixels=ctx.createImageData(n,n),heights=new Float32Array(n*n);
  let seed=817201;const rng=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const idx=(x,y)=>((x+n)%n)+((y+n)%n)*n;
  for(let y=0;y<n;y++)for(let x=0;x<n;x++)heights[y*n+x]=kind==='skin'?(rng()-.5)*.09:.24*Math.sin(x*Math.PI/2)*Math.sin(y*Math.PI/2)+.08*(rng()-.5);
  if(kind==='skin')for(let i=0;i<440;i++){
    const x=Math.floor(rng()*n),y=Math.floor(rng()*n),r=.45+rng(),depth=.18+rng()*.34;
    for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++)heights[idx(x+dx,y+dy)]-=depth*Math.exp(-(dx*dx+dy*dy)/(r*r));
  }
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const a=heights[idx(x-1,y)]-heights[idx(x+1,y)],b=heights[idx(x,y-1)]-heights[idx(x,y+1)],l=Math.hypot(a,b,1);
    pixels.data.set([127.5*(1+a/l),127.5*(1+b/l),127.5*(1+1/l),255],4*(y*n+x));
  }
  ctx.putImageData(pixels,0,0);
  const tex=new T.CanvasTexture(c);tex.flipY=false;tex.wrapS=tex.wrapT=T.RepeatWrapping;
  tex.repeat.setScalar(kind==='skin'?18:12);tex.anisotropy=anisotropy;return tex;
}
function surface(meshes,anisotropy){
  const normals={},labels=new Set(),slots=[],materials=new Map();
  function classify(mesh,mat,label){
    if(/hair|brow|lash|beard|cabello/i.test(mesh.name+' '+mat.name))return 'hair';
    if(/^Skin_|^Body|^Head/i.test(label)||/skin|piel|head/i.test(mat.name))return 'skin';
    return clothingNames.has(label)||/shirt|pants|trouser|cloth|shoe|garment/i.test(mat.name)?'cloth':'other';
  }
  for(const mesh of meshes){
    let label=mesh.name;
    for(let p=mesh;p;p=p.parent)if(clothingNames.has(p.name)){label=p.name;break;}
    labels.add(label);slots.push({mesh,label,visible:mesh.visible});mesh.frustumCulled=false;
    mesh.castShadow=mesh.receiveShadow=true;
    const setup=original=>{
      const kind=classify(mesh,original,label),key=original.uuid+'-'+kind+'-'+label;
      if(materials.has(key))return materials.get(key).mat;
      const mat=original.clone();
      if(mat.map)mat.map.anisotropy=anisotropy;
      if(mat.isMeshStandardMaterial&&(kind==='skin'||kind==='cloth')){
        mat.metalness=0;
        if(!mat.normalMap&&mesh.geometry.hasAttribute('uv')&&typeof document!=='undefined'){
          mat.normalMap=normals[kind]||=texNormal(kind,anisotropy);
          mat.normalScale.setScalar(kind==='skin'?.34:.23);
        }
      }
      if(kind==='hair'&&mat.transparent&&mat.opacity>=.99){mat.alphaTest=Math.max(.25,mat.alphaTest);mat.transparent=false;mat.depthWrite=true;}
      materials.set(key,{mat,original,kind,label,color:mat.color?.clone(),rough:mat.roughness,scale:mat.normalScale?.clone()});
      return mat;
    };
    mesh.material=Array.isArray(mesh.material)?mesh.material.map(setup):setup(mesh.material);
  }
  const available=Object.keys(OUTFITS).filter(id=>OUTFITS[id].some(label=>labels.has(label)&&/^(Top|Outfit)_/.test(label)));
  const defaultOutfit=available[0],modular=Boolean(defaultOutfit);
  const choices=['original',...available.filter(id=>id!==defaultOutfit)].map(id=>({id,label:outfits[id]}));
  const appearance={outfit:'original',color:null,finish:'natural',detail:1,cloth:null,pants:null};
  function setAppearance(changes){
    Object.assign(appearance,changes);
    const {outfit,color,finish,cloth,pants,detail}=appearance;
    const use=choices.some(row=>row.id===outfit)&&outfit!=='original'?outfit:defaultOutfit;
    const visible=new Set(OUTFITS[use]);
    for(const slot of slots)slot.mesh.visible=modular&&clothingNames.has(slot.label)?visible.has(slot.label):slot.visible;
    for(const {mat,color:base,kind,label,rough,scale} of materials.values()){
      if(base){
        mat.color.copy(base);
        const tint=label==='Trousers'?({blue:'#768bb9',black:'#676b70'}[pants]||null):kind==='cloth'&&label!=='Shoes'?color:null;
        if(tint)mat.color.multiply(new T.Color(tint));
      }
      if(Number.isFinite(rough)){
        mat.roughness=kind==='skin'?clamp(rough*(finish==='matte'?1.18:finish==='satin'?.65:1),.12,1):
          kind==='cloth'&&Number.isFinite(cloth)?clamp(rough*cloth/.75,.18,1):rough;
      }
      if(scale)mat.normalScale.copy(scale).multiplyScalar(Number.isFinite(detail)?detail:1);
    }
  }
  function disposeMaterials(){
    const textures=new Set(),originals=new Set(),sources=new Set();
    for(const {mat,original} of materials.values()){
      originals.add(original);
      for(const item of Object.values(mat))if(item?.isTexture)textures.add(item);
      mat.dispose();
    }
    for(const mat of originals){for(const item of Object.values(mat))if(item?.isTexture)textures.add(item);mat.dispose();}
    for(const item of textures){if(item.source?.data)sources.add(item.source.data);item.dispose();}
    for(const image of sources)image.close?.();
  }
  return {choices,setAppearance,disposeMaterials,visible:()=>slots.filter(x=>x.mesh.visible).map(x=>x.mesh)};
}
const clipId=i=>'clip:'+i;
function clipIndex(id){return typeof id==='string'&&/^clip:\d+$/.test(id)?Number(id.slice(5)):-1;}
function poseSnapshot(nodes){
  return nodes.map(node=>({node,q:node.quaternion.clone(),p:node.position.clone(),s:node.scale.clone(),m:node.morphTargetInfluences?.slice()}));
}
function restore(rows){
  for(const {node,q,p,s,m} of rows){
    node.quaternion.copy(q);node.position.copy(p);node.scale.copy(s);
    if(m)for(let i=0;i<m.length;i++)node.morphTargetInfluences[i]=m[i];
  }
}
function express(meshes,values,state){
  const face=state.face||{},recipe=EXPRESSIONS[face.expression]||{},strength=clamp(face.strength??face.expressionStrength??1,0,1);
  const targets={};for(const [key,value] of Object.entries(recipe))targets[key]=value*strength;
  function add(keys,value){if(value>0)for(const key of keys)targets[key]=Math.max(targets[key]||0,value);}
  for(const id of ['blink','smile','brow','jaw'])add(faceLinks[id],values[id]);
  add(['eyeLookInLeft','eyeLookOutRight'],Math.max(0,values.lookX)*.7);add(['eyeLookOutLeft','eyeLookInRight'],Math.max(0,-values.lookX)*.7);
  add(['eyeLookUpLeft','eyeLookUpRight'],Math.max(0,values.lookY)*.7);add(['eyeLookDownLeft','eyeLookDownRight'],Math.max(0,-values.lookY)*.7);
  if(state.capture){
    // Preserve the detector's left/right coefficients and non-manual features
    // available on this actor. A manually edited control takes priority.
    const controlFor=k=>k.startsWith('eyeBlink')?'blink':k.startsWith('mouthSmile')?'smile':
      /^brow(Inner|Outer)Up/.test(k)?'brow':k==='jawOpen'?'jaw':/^eyeLook(In|Out)/.test(k)?'lookX':
      /^eyeLook(Up|Down)/.test(k)?'lookY':null;
    for(const [key,v] of Object.entries(state.capture.blendshapes)){
      const id=controlFor(key);
      if(!id||face[id]===state.capture.face[id])targets[key]=v;
    }
  }
  for(const mesh of meshes)for(const [key,value] of Object.entries(targets)){
    const index=mesh.morphTargetDictionary[key];if(index!=null)mesh.morphTargetInfluences[index]=value;
  }
}
export function createStudioCharacter(gltf,{id,name,anisotropy=1}={}){
  const original=gltf.scene,root=new T.Group(),body=new T.Group(),bones=[],meshes=[],morphs=[],animatedNodes=[];
  root.name='Actor_Manus';body.name='Personaje';root.add(body);body.add(original);
  original.traverse(node=>{
    if(node.isBone)bones.push(node);
    if(node.isMesh){meshes.push(node);if(node.morphTargetDictionary)morphs.push(node);}
    animatedNodes.push(node);
  });
  const clips=gltf.animations||[],mixer=new T.AnimationMixer(original),idle=clips.find(c=>/^idle$/i.test(c.name));
  if(idle){mixer.clipAction(idle).play();mixer.update(0);}
  root.updateMatrixWorld(true);
  const box=new T.Box3().setFromObject(original,true),h=box.max.y-box.min.y;
  if(!Number.isFinite(h)||h<.000001)throw Error('El archivo no contiene geometría visible.');
  const center=box.getCenter(new T.Vector3()),factor=1.75/h;
  body.scale.setScalar(factor);body.position.set(-center.x*factor,-box.min.y*factor,-center.z*factor);root.updateMatrixWorld(true);
  const neutral=poseSnapshot(animatedNodes);
  if(idle){mixer.stopAllAction();restore(neutral);root.updateMatrixWorld(true);}
  const rig=createAvatarRig(T),retarget=createRetarget(root,bones,1.75);
  const captures=surface(meshes,clamp(anisotropy,1,8));
  const atlas=createCharacterAnatomy(body,retarget.byId,retarget.rows);root.add(atlas.group);
  const blendNames=new Set(morphs.flatMap(m=>Object.keys(m.morphTargetDictionary)));
  const has=id=>retarget.byId.has(id);
  const faceControls=Object.entries(faceLinks).filter(([key,targets])=>targets.some(t=>blendNames.has(t))||key==='jaw'&&has('jaw')||/^look/.test(key)&&(has('eye.L')||has('eye.R'))).map(([k])=>k);
  const originalBoneNames=Object.fromEntries(retarget.rows.map(r=>[r.id,retarget.byId.get(r.id).name]));
  const info={id,name:name||MODELS[id]?.name||'GLB importado',joints:retarget.rows.map(r=>r.id),jointRows:retarget.rows,faceControls,
    clips:clips.map((c,i)=>({id:clipId(i),label:c.name||'Animación '+(i+1),duration:Math.max(.001,c.duration)})),outfits:captures.choices,
    originalBoneNames,expressions:[...blendNames],stats:{bones:bones.length,triangles:0,expressions:blendNames.size}};
  const samples=new Map();
  function sampleClip(index,t){
    let tracks=samples.get(index);
    if(!tracks){
      tracks=clips[index].tracks.map(track=>({binding:T.PropertyBinding.create(original,track.name),curve:track.createInterpolant()}));
      samples.set(index,tracks);
    }
    for(const {binding,curve} of tracks)binding.setValue(curve.evaluate(t),0);
  }
  const sourceBones=new Map();
  for(const bone of bones)for(const key of [bone.name,bone.userData.name].filter(Boolean))sourceBones.set(key,bone);
  let mode='skin',layers={},selected=null,state={};
  function setAppearance(changes={}){
    captures.setAppearance(changes);
    info.stats.triangles=captures.visible().reduce((n,m)=>n+(m.geometry.index?.count||m.geometry.attributes.position.count)/3,0);
  }
  function applyState(next={},driver){
    state=next;
    const idx=clipIndex(next.movement),clip=clips[idx];
    restore(neutral);
    if(clip){
      const t=Math.max(0,Number(next.time)||0)*(Number(next.speed)||1);
      sampleClip(idx,t<=clip.duration?t:clip.duration>0?t%clip.duration:0);
    }
    if(!driver){rig.apply(next);driver=rig;}
    retarget.drive(driver,next,!!clip);
    for(const [key,angles] of Object.entries(next.rawBones||{})){
      const b=sourceBones.get(key)||sourceBones.get(T.PropertyBinding.sanitizeNodeName(key));
      if(!b||!Array.isArray(angles)||angles.length!==3||!angles.every(Number.isFinite))continue;
      b.quaternion.multiply(new T.Quaternion().setFromEuler(new T.Euler(...angles.map(a=>T.MathUtils.degToRad(clamp(a,-180,180))))));
    }
    if(!clip&&next.ground!==false)retarget.alignFloor();
    express(morphs,driver.faceValues,next);
    root.updateMatrixWorld(true);atlas.update(layers,selected);
  }
  function setMode(next,flags=layers,id=selected){
    mode=next;layers={...flags};selected=id;body.visible=mode!=='anatomy';atlas.group.visible=!body.visible;
    atlas.update(layers,selected);
  }
  function visible(){return mode==='anatomy'?atlas.entries.filter(e=>e.mesh.visible).map(e=>e.mesh):captures.visible();}
  let runningExports=0,disposeRequested=false,disposed=false;
  function dispose(){
    disposeRequested=true;root.removeFromParent();
    if(runningExports||disposed)return;
    disposed=true;
    mixer.stopAllAction();mixer.uncacheRoot(original);captures.disposeMaterials();atlas.dispose();rig.skeleton.dispose();
    const skeletons=new Set(),geometry=new Set();
    for(const mesh of meshes){geometry.add(mesh.geometry);if(mesh.isSkinnedMesh)skeletons.add(mesh.skeleton);}
    for(const g of geometry)g.dispose();for(const sk of skeletons)sk.dispose();
  }
  setAppearance();applyState();
  // Export from a separate hierarchy, preserving a paused pose even when the live
  // studio continues drawing or moves to a different actor during texture encoding.
  async function exportModel(kind='skin',selectedClip=null,exportState=state){
    runningExports++;
    const copies=new Map(),exportSkeletons=new Set();
    try{
      const {scene,animations}=makeExport(kind,selectedClip,exportState);
      function copyMaterial(material){
        if(!copies.has(material))copies.set(material,material.clone());
        return copies.get(material);
      }
      scene.traverse(node=>{
        if(node.isSkinnedMesh)exportSkeletons.add(node.skeleton);
        if(node.isMesh)node.material=Array.isArray(node.material)?node.material.map(copyMaterial):copyMaterial(node.material);
      });
      const {GLTFExporter}=await import('./vendor/exporters/GLTFExporter.js');
      const bytes=await new GLTFExporter().parseAsync(scene,{binary:true,trs:true,onlyVisible:true,animations,maxTextureSize:4096});
      return new Blob([bytes],{type:'model/gltf-binary'});
    }finally{
      for(const material of copies.values())material.dispose();
      for(const skeleton of exportSkeletons)skeleton.dispose();
      runningExports--;if(disposeRequested)dispose();
    }
  }
  function makeExport(kind,selectedClip,exportState){
    let source,animations=[];
    if(kind==='anatomy'){
      source=new T.Scene();source.name='Anatomía esquemática';
      const old=atlas.group.visible;atlas.group.visible=true;atlas.update(layers,selected);
      for(const e of atlas.entries)if(e.mesh.visible)source.add(e.mesh.clone(false));
      atlas.group.visible=old;
    }else{
      source=cloneSkin(body);source.visible=true;
      const sourceNodes=[],cloneByOriginal=new Map();
      source.traverse(n=>sourceNodes.push(n));let cursor=0;body.traverse(n=>cloneByOriginal.set(n,sourceNodes[cursor++]));
      const movement=selectedClip||exportState.movement,n=clipIndex(movement);
      if(kind==='complete')animations=clips.slice();
      if(movements[movement]||clips[n]){
        const sampled=bake(movement,exportState,cloneByOriginal);
        if(kind==='complete'&&clips[n])animations[n]=sampled;
        else animations.push(sampled);
      }
      // Importers can also address a source animation by node UUID if its name is empty.
      const idMap=new Map(Array.from(cloneByOriginal,([a,b])=>[a.uuid,b.uuid]));
      animations=animations.map(anim=>{
        if(!anim.tracks.some(t=>idMap.has(t.name.split('.')[0])))return anim;
        const copy=anim.clone();for(const t of copy.tracks){const i=t.name.indexOf('.'),mapped=idMap.get(t.name.slice(0,i));if(mapped)t.name=mapped+t.name.slice(i);}
        return copy;
      });
    }
    const scene=new T.Scene();scene.name=info.name;scene.userData={estudio:'Manus',modelo:info.name};
    if(MODELS[id])scene.userData.atribucion='Microsoft Rocketbox, MIT © 2020 Microsoft. Conversiones de Avatar Studio, MIT © 2026 Rohit Biradar.';
    if(kind==='anatomy')source.children.slice().forEach(o=>scene.add(o));else scene.add(source);
    return {scene,animations};
  }
  function bake(movement,base,cloneByOriginal){
    const originalClip=clips[clipIndex(movement)],duration=originalClip?.duration||movements[movement][1];
    const frames=Math.max(2,Math.min(3200,Math.ceil(duration*24))+1),time=Float32Array.from({length:frames},(_,i)=>i/(frames-1)*duration);
    const records=[];
    const nodes=new Set(bones);
    if(originalClip)for(const track of originalClip.tracks){
      const binding=T.PropertyBinding.parseTrackName(track.name),node=T.PropertyBinding.findNode(original,binding.nodeName);
      if(node)nodes.add(node);
    }
    for(const node of new Set([...nodes,...morphs])){
      const copy=cloneByOriginal.get(node);if(!copy||node.isMesh&&!node.visible)continue;
      for(const [channel,size,Type] of [['position',3,T.VectorKeyframeTrack],['quaternion',4,T.QuaternionKeyframeTrack],['scale',3,T.VectorKeyframeTrack],['morphTargetInfluences',node.morphTargetInfluences?.length,T.NumberKeyframeTrack]]){
        if(!size)continue;
        records.push({node,id:copy.uuid,channel,size,Type,data:new Float32Array(frames*size)});
      }
    }
    const before=state;
    try{
      for(let i=0;i<frames;i++){
        applyState({...base,movement,speed:1,time:i===frames-1?(originalClip?duration:0):time[i]});
        for(const r of records){
          const prop=r.node[r.channel],j=i*r.size;
          if(prop.toArray)prop.toArray(r.data,j);else r.data.set(prop,j);
          if(r.channel==='quaternion'&&i>0&&r.data[j]*r.data[j-4]+r.data[j+1]*r.data[j-3]+r.data[j+2]*r.data[j-2]+r.data[j+3]*r.data[j-1]<0)for(let k=0;k<4;k++)r.data[j+k]*=-1;
        }
      }
    }finally{applyState(before);}
    const tracks=records.map(r=>{
      const constant=r.data.every((val,i)=>Math.abs(val-r.data[i%r.size])<1e-6);
      return new r.Type(r.id+'.'+r.channel,constant?time.subarray(0,1):time,constant?r.data.subarray(0,r.size):r.data);
    });
    return new T.AnimationClip(originalClip?.name||movements[movement][0],duration,tracks);
  }
  return {root,info,applyState,setAppearance,setFinish:finish=>setAppearance({finish}),setMode,meshes:visible,structures:()=>atlas.entries,isolate:id=>setMode(mode,layers,id),
    jointWorld:(id,out=new T.Vector3())=>retarget.byId.get(id)?.getWorldPosition(out)||null,getHandChannels:retarget.handChannels,stats:()=>info.stats,exportModel,dispose};
}
