import * as THREE from 'three';
import {GLTFLoader} from './vendor/loaders/GLTFLoader.js';
import {OrbitControls} from './vendor/controls/OrbitControls.js';
import {createCanvasRenderer} from './avatar-raster.js';
import {createAvatarRig,JOINTS,MOVEMENTS,FACE_CONTROLS} from './avatar-rig.js';
import {attachSkinThickness} from './avatar-skin.js';
import {bindCharacterSurface,bindNativeSurface} from './native-surface.js';
import {BINDING} from './avatar-binding.js';

import {MODELS} from './personajes/contract.mjs';
import {withHandEdits} from './studio-hands.js';
import {inspectH553,drawH553} from './h553-inspection.js';

const nativeDurations={breathe:4.65,walk:1.19,wave:1.18,squat:3.5};
const nativeClips=MOVEMENTS.filter(row=>row.id!=='none').map(row=>({...row,duration:nativeDurations[row.id]}));
const nativeOutfits=[{id:'studio',label:'Conjunto de calle'},{id:'base',label:'Ropa de estudio'}];
const nativeId=id=>id==='female'||id==='male';
const handJoint=id=>/^hand\.|^(thumb|index|middle|ring|pinky)(Meta|[123])\./.test(id);
const scenes = {
  studio:   {key:[-2.4,3.3,3.1],fill:[2.5,1.7,2.3],edge:[1.8,2.9,-2.2],powers:[2.00,.63,1.30,.80,.64],colors:[0xffecdc,0xe2edff,0xffe2c1],angle:0},
  portrait: {key:[-1.25,2.75,3],fill:[1.65,1.1,2.8],edge:[1.15,2.55,-1.7],powers:[1.72,.80,1.12,.86,.79],colors:[0xffe9d8,0xe6f0ff,0xffeedc],angle:-.22},
  side:     {key:[-3.1,2.25,.45],fill:[2,.9,2.3],edge:[1.5,2.7,-2.6],powers:[2.55,.38,1.35,.46,.53],colors:[0xffdbb5,0xc3ddff,0xffead5],angle:-.9},
  rim:      {key:[1.6,2.9,-2.45],fill:[-.55,1.65,3.1],edge:[-2.3,2.1,-2.3],powers:[3.25,.94,1.52,.48,.48],colors:[0xffd9a7,0xe6f0ff,0xc4dfff],angle:2.12}
};
// Photographing softboxes into the environment gives rough skin broad highlights
// and gives the cornea and hair recognisable, differently shaped reflections.
function makeStudioEnvironment(renderer){
  const stage=new THREE.Scene();stage.background=new THREE.Color(.07,.082,.098);
  const plane=new THREE.PlaneGeometry(),materials=[];
  const card=(position,width,height,rgb,energy)=>{
    const material=new THREE.MeshBasicMaterial({color:new THREE.Color(rgb).multiplyScalar(energy),side:THREE.DoubleSide,toneMapped:false});
    const object=new THREE.Mesh(plane,material);object.position.fromArray(position);object.scale.set(width,height,1);
    object.lookAt(0,0,0);stage.add(object);materials.push(material);
  };
  card([-2.3,1.7,2.4],2.35,3.2,0xffeee1,5.2);
  card([2.7,.15,1.65],1.6,3,0xe0eeff,2.1);
  card([1.25,1.8,-2.3],.65,3.1,0xffe0c5,7.0);
  card([-1.5,2.75,-1.3],2.2,1.1,0xf1f6ff,2.0);
  const generator=new THREE.PMREMGenerator(renderer),map=generator.fromScene(stage,.012);
  generator.dispose();plane.dispose();materials.forEach(m=>m.dispose());return map;
}
function applyMaterialDetail(m,kind){
  const mat=m.material;
  if(kind==='wardrobe'){
    if(mat.isMeshPhysicalMaterial && !mat.sheen && !/suela|goma|rubber/i.test(mat.name)){
      mat.sheen=.18;mat.sheenColor.set(0x9b9b95);mat.sheenRoughness=.82;
    }
  }else if(kind==='skin'&&mat.isMeshPhysicalMaterial){
    if(/ojos|eyes/i.test(mat.name)){
      mat.ior=1.376;mat.clearcoat=.88;mat.clearcoatRoughness=.082;mat.specularIntensity=.62;
    }else if(/cabello|hair/i.test(mat.name)&&m.geometry.hasAttribute('tangent')){
      mat.anisotropy=.37;mat.anisotropyRotation=Math.PI/2;mat.specularIntensity=.42;
    }else if(/piel|skin|epidermis/i.test(mat.name)){
      mat.clearcoat=.038;mat.clearcoatRoughness=.29;
    }
  }
  if(mat.alphaTest>0)mat.alphaToCoverage=true;
}
const clamp=THREE.MathUtils.clamp, scratch=new THREE.Vector3(), direction=new THREE.Vector3();
const humanMaterial=mat=>/piel|skin|body|dermis/i.test(mat.name);
function outlineCanvas(){
  const el=document.createElement('canvas');el.style.cssText='position:absolute;inset:0;pointer-events:none';el.setAttribute('aria-hidden','true');return el;
}
export async function createAvatarViewer(host,feedback,initialAppearance={}){
  const scene=new THREE.Scene(),world=new THREE.Group();world.name='Avatar_Manus';scene.add(world);
  const camera=new THREE.PerspectiveCamera(29,1,.018,28);
  let canvas=document.createElement('canvas');const attributes={alpha:true,antialias:true,powerPreference:'high-performance',preserveDrawingBuffer:true};
  let native,software,context,env,ground;
  try{context=canvas.getContext('webgl2',attributes);if(context)native=new THREE.WebGLRenderer({...attributes,canvas,context})}catch{}
  if(!native&&context)canvas=document.createElement('canvas');
  canvas.dataset.lsaRender='';
  canvas.setAttribute('aria-label','Avatar tridimensional articulado. Arrastrá para orbitar y usá la rueda para acercarte.');host.append(canvas);
  const overlay=outlineCanvas();host.append(overlay);
  const controls=new OrbitControls(camera,canvas);controls.enableDamping=true;controls.dampingFactor=.2;controls.rotateSpeed=.6;controls.zoomSpeed=.82;controls.minDistance=.13;controls.maxDistance=9;
  const rig=createAvatarRig(THREE);world.add(rig.root);
  const lights=[new THREE.DirectionalLight(0xffeddf),new THREE.DirectionalLight(0xe5efff),new THREE.DirectionalLight(0xffd8ac),new THREE.HemisphereLight(0xfff3e5,0x83959e)];
  lights.forEach(l=>scene.add(l));for(const l of lights.slice(0,3)){l.target.position.set(0,.94,0);scene.add(l.target)}
  if(native){
    native.outputColorSpace=THREE.SRGBColorSpace;native.toneMapping=THREE.ACESFilmicToneMapping;native.setClearColor(0,0);
    native.shadowMap.enabled=true;native.shadowMap.type=THREE.PCFSoftShadowMap;
    lights[0].castShadow=true;lights[0].shadow.mapSize.set(1536,1536);Object.assign(lights[0].shadow.camera,{left:-1.4,right:1.4,top:1.4,bottom:-1.4,near:.3,far:9});lights[0].shadow.camera.updateProjectionMatrix();lights[0].shadow.normalBias=.002;lights[0].shadow.bias=-.00015;
    env=makeStudioEnvironment(native);scene.environment=env.texture;
    ground=new THREE.Mesh(new THREE.PlaneGeometry(30,30),new THREE.ShadowMaterial({opacity:.21}));ground.rotation.x=-Math.PI/2;ground.position.y=-.004;ground.receiveShadow=true;scene.add(ground);
  }else software=createCanvasRenderer(canvas);
  const loader=new GLTFLoader(),assets=new Map(), parts={skin:null,anatomy:null,wardrobe:null};
  const surface=new THREE.Group();surface.name='Avatar_y_vestuario';world.add(surface);
  const atlasIndex=[],projected=[],materials=new Map();
  let mode='skin',light='studio',finish='natural',exposure=1,selected='upperArm.R',focus='body',layers={bones:true,muscles:true,tendons:true};
  let height=1,width=1,poseVersion=0,dirty=true,frameId=0,playing=false,lastTime=0,dragging=false,contextLost=false,disposed=false;
  let rawState={},state={},character=null,detail=null,detailSide=null,detailRequest=0,returnCamera=null;
  let awake=true,recording=null,resizePending=true;
  let inspectionInput=null,inspection=null,inspectionVersion=-1,inspectionHits=[],inspectionReadout='';
  const characters=new Map(),retiredDetails=new Set();
  const studio={environment:1,detail:1,cloth:.75,shadows:true,background:null,quality:'high',pants:null};
  const materialDefaults=new WeakMap();
  let timeline=null,focusOrigin=null,pressed=null,isolated=null,framing={span:2.1,horizontal:.9};
  let actual={variant:'male',outfit:'base',color:null},desired={...actual,...initialAppearance};
  let desiredMode='skin',revision=0,inFlight=0,exporting=0,activeTask=null;
  const listeners=new AbortController();
  function invalidate(){if(disposed)return;dirty=true;if(awake&&!frameId&&!contextLost)frameId=requestAnimationFrame(tick)}
  function tissue(m){return m.userData.layer||m.geometry.userData.layer||m.parent?.userData?.layer||''}
  function structures(m){return m.userData.structures||m.geometry.userData.structures||m.parent?.userData?.structures||[]}
  async function readBinary(path){
    const response=await fetch('./assets/'+path);
    if(!response.ok)throw Error('No se pudo cargar '+path);
    return response.arrayBuffer();
  }
  function assetFor(kind,variant){
    const key=kind+'-'+variant;
    if(assets.has(key))return assets.get(key).promise;
    const female=variant==='female',suffix=female?'-female':'',entry={value:null,promise:null};
    const files={skin:'avatar'+suffix+'.glb',wardrobe:'wardrobe-'+variant+'.glb',anatomy:'avatar-anatomy'+suffix+'.glb'};
    let extra=null;
    if(kind==='skin')extra=readBinary('avatar'+suffix+'-thickness.bin').catch(()=>null);
    if(kind==='wardrobe')extra=readBinary('wardrobe-'+variant+'-mask.bin');
    const shape=kind==='skin'?readBinary('avatar'+suffix+'.surface.bin'):null;
    const face=kind==='skin'?readBinary('avatar'+suffix+'.face.bin').catch(error=>{console.warn(error);return null;}):null;
    entry.promise=Promise.all([loader.loadAsync('./assets/'+files[kind]),extra,shape,face]).then(([gltf,data,detailData,faceData])=>{
      const root=gltf.scene,meshes=[];
      root.traverse(m=>{
        if(!m.isMesh)return;
        m.castShadow=true;m.receiveShadow=!m.material.transparent;m.frustumCulled=false;meshes.push(m);
        applyMaterialDetail(m,kind);
        if(kind==='skin'&&humanMaterial(m.material)&&data)attachSkinThickness(m,data);
        for(const name of ['map','normalMap','roughnessMap']){
          if(m.material[name])m.material[name].anisotropy=native?Math.min(8,native.capabilities.getMaxAnisotropy()):1;
        }
      });
      root.name={skin:'Superficie',anatomy:'Anatomia',wardrobe:'Vestuario'}[kind];
      root.userData.variant=variant;
      if(detailData&&faceData){
        root.applySurfaceDetail=bindCharacterSurface(meshes,detailData,faceData);
        root.hasFaceSurface=true;
      }else if(detailData){
        const mesh=meshes.find(m=>m.name==='Piel');
        root.applySurfaceDetail=bindNativeSurface(mesh,detailData);
      }
      const value={root,meshes,kind,variant,mask:kind==='wardrobe'?new Uint8Array(data):null,baseColors:new Map(),baseRoughness:new Map()};
      for(const mesh of meshes){
        const mat=mesh.material;
        if(kind==='skin'&&humanMaterial(mat))value.baseRoughness.set(mat,mat.roughness);
        if(kind==='wardrobe'&&(mat.userData.garment==='upper'||mesh.userData.garment==='upper'||mesh.parent?.userData.garment==='upper'||/remera|camiseta|shirt|polo|buzo|jersey/i.test(mat.name)))value.baseColors.set(mat,mat.color.clone());
      }
      entry.value=value;return value;
    }).catch(error=>{assets.delete(key);throw error});
    assets.set(key,entry);return entry.promise;
  }
  function disposePart(part){
    const geoms=new Set(),mats=new Set(),textures=new Set(),sources=new Set(),skeletons=new Set();
    for(const mesh of part.meshes){
      geoms.add(mesh.geometry);mats.add(mesh.material);
      if(mesh.isSkinnedMesh)skeletons.add(mesh.skeleton);
    }
    for(const material of mats)for(const value of Object.values(material))if(value?.isTexture)textures.add(value);
    for(const texture of textures){if(texture.source?.data)sources.add(texture.source.data);texture.dispose()}
    for(const source of sources)source.close?.();
    geoms.forEach(g=>g.dispose());mats.forEach(m=>m.dispose());skeletons.forEach(sk=>sk.dispose());
  }
  async function characterAsset(look){
    const imported=look.variant==='import',key=imported?look.file:look.variant;
    if(imported&&!key)throw Error('Seleccioná un archivo GLB.');
    if(!characters.has(key)){
      const entry={value:null};
      const model=MODELS[look.variant];
      const file=imported?look.file.arrayBuffer().then(data=>loader.parseAsync(data,'')):
        loader.loadAsync('./personajes/assets/'+model.file);
      entry.promise=Promise.all([file,import('./studio-character.js')]).then(([gltf,module])=>{
        entry.value=module.createStudioCharacter(gltf,{
          id:look.variant,name:imported?look.file.name.replace(/\.glb$/i,''):model.name,
          anisotropy:native?Math.min(8,native.capabilities.getMaxAnisotropy()):1
        });
        return entry.value;
      }).catch(error=>{characters.delete(key);throw error});
      characters.set(key,entry);
    }
    return characters.get(key).promise;
  }
  function installCharacter(next){
    if(character===next)return;
    character?.root.removeFromParent();
    if(next||character){isolated=null;if(focus==='part')focus='body'}
    character=next;
    if(next)world.add(next.root);
  }
  function prune(){
    if(inFlight||exporting)return;
    for(const old of retiredDetails){old.dispose();retiredDetails.delete(old)}
    for(const [key,entry] of characters){
      if(entry.value&&entry.value!==character){entry.value.dispose();characters.delete(key)}
    }
    for(const [key,entry] of assets){
      if(entry.value&&!Object.values(parts).includes(entry.value)){
        disposePart(entry.value);assets.delete(key);
      }
    }
  }
  function prepareMask(skin,garment){
    if(!garment)return;
    const mesh=skin.meshes.find(m=>humanMaterial(m.material));
    const original=skin.originalIndex||mesh?.geometry.index;
    if(!original||garment.mask.length!==Math.ceil(original.count/24))throw Error('La máscara de vestuario no corresponde al cuerpo.');
    if(garment.maskedIndex)return;
    const kept=[];
    for(let face=0;face<original.count/3;face++){
      if(garment.mask[face>>3]&(1<<(face&7)))continue;
      const i=3*face;kept.push(original.getX(i),original.getX(i+1),original.getX(i+2));
    }
    skin.bodyMesh=mesh;skin.originalIndex=original;
    garment.maskedIndex=new THREE.BufferAttribute(new original.array.constructor(kept),1);
  }
  function dress(skin,garment,color){
    if(skin.bodyMesh){
      const geometry=skin.bodyMesh.geometry,index=garment?garment.maskedIndex:skin.originalIndex;
      if(geometry.index!==index){
        // Release the previous WebGL element buffer before replacing its JS handle.
        geometry.dispose();geometry.setIndex(index);
      }
    }
    for(const mesh of skin.meshes){
      const baseCloth=mesh.userData.category==='garment'||mesh.parent?.userData.category==='garment'||mesh.geometry.userData.category==='garment'||/short_de_estudio/i.test(mesh.name);
      if(baseCloth)mesh.visible=!garment;
    }
    if(garment)for(const [material,base] of garment.baseColors){
      if(color)material.color.set(color);else material.color.copy(base);
    }
  }
  function install(kind,next){
    const prev=parts[kind];if(prev===next)return;
    if(prev){rig.unbindScene(prev.root);prev.root.removeFromParent()}
    parts[kind]=next;
    if(kind==='anatomy'){
      const previous=isolated;atlasIndex.length=0;isolated=null;
      if(next)for(const mesh of next.meshes)for(const item of structures(mesh))atlasIndex.push({...item,id:atlasIndex.length,mesh});
      if(previous&&atlasIndex[previous.id]?.name===previous.name)isolated=atlasIndex[previous.id];
      if(!isolated&&focus==='part')focus='body';
    }
    if(!next)return;
    rig.bindScene(next.root);(kind==='anatomy'?world:surface).add(next.root);
  }
  function syncVisibility(){
    const showBody=!detail&&!character;
    surface.visible=showBody&&mode!=='anatomy';
    if(parts.anatomy){
      parts.anatomy.root.visible=showBody&&mode==='anatomy';
      parts.anatomy.meshes.forEach(m=>{
        m.visible=isolated?m===isolated.mesh:layers[tissue(m)]!==false;
        m.geometry.setDrawRange(isolated?isolated.start*3:0,isolated?isolated.count*3:Infinity);
      });
    }
    if(character){character.setMode(mode,layers,isolated?.id??null);character.root.visible=!detail}
    if(detail)detail.setMode(mode);
    if(ground)ground.visible=studio.shadows&&!detail;
    canvas.style.opacity=mode==='rig'?'.35':'1';
  }
  async function transition(forceAtlas=false){
    const ticket=++revision,look={...desired},nextMode=desiredMode;
    inFlight++;
    try{
      if(nativeId(look.variant)){
        const needAtlas=forceAtlas||(nextMode==='anatomy'&&!detail)||parts.anatomy?.variant===look.variant;
        const results=await Promise.allSettled([
          assetFor('skin',look.variant),look.outfit==='studio'?assetFor('wardrobe',look.variant):null,
          needAtlas?assetFor('anatomy',look.variant):null
        ]);
        if(disposed||ticket!==revision)return actual;
        const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;
        const [skin,wardrobe,atlas]=results.map(r=>r.value);
        prepareMask(skin,wardrobe);installCharacter(null);
        install('skin',skin);install('wardrobe',wardrobe);install('anatomy',atlas);
        surface.userData={...skin.root.userData,variant:look.variant,outfit:look.outfit,color:look.color};
        dress(skin,wardrobe,look.color);
        materials.clear();for(const entry of skin.baseRoughness)materials.set(...entry);
      }else{
        const actor=await characterAsset(look);
        if(disposed||ticket!==revision)return actual;
        if(!actor.info.outfits.some(item=>item.id===look.outfit))look.outfit=actor.info.outfits[0]?.id||'original';
        actor.setAppearance({...look,finish,detail:studio.detail,cloth:studio.cloth,pants:studio.pants});
        for(const kind of Object.keys(parts))install(kind,null);
        installCharacter(actor);materials.clear();
      }
      actual=look;desired={...look};mode=nextMode;
      syncVisibility();setFinish(finish);applyState(rawState);
      return {...actual};
    }catch(error){
      if(ticket===revision){desired={...actual};desiredMode=mode}
      throw error;
    }finally{inFlight--;prune()}
  }
  function refresh(forceAtlas=false){
    const p=transition(forceAtlas);activeTask=p;p.then(()=>{if(activeTask===p)activeTask=null},()=>{if(activeTask===p)activeTask=null});return p;
  }
  function setAppearance(changes={}){
    desired={...desired,...changes};
    if(!nativeId(desired.variant)&&!(desired.variant in MODELS)&&desired.variant!=='import')throw Error('Personaje desconocido.');
    if(nativeId(desired.variant)&&!['base','studio'].includes(desired.outfit))desired.outfit='studio';
    return refresh();
  }
  function showMode(next){desiredMode=next;return refresh()}
  async function load(kind){
    if(activeTask)await activeTask;
    if(character)return kind==='character'?character:null;
    if(kind==='anatomy'&&!parts.anatomy)await refresh(true);
    return parts[kind];
  }
  function showLayer(key,on){
    if(isolated||detail)releaseStructure();
    layers[key]=on;detail?.showLayer(key,on);syncVisibility();invalidate();
  }
  function selectionBox(){
    if(!isolated)return null;
    const m=isolated.mesh;
    if(character)return new THREE.Box3().setFromObject(m,true);
    const box=new THREE.Box3(),g=m.geometry,indices=g.index;
    const first=isolated.start*3,end=first+isolated.count*3,step=Math.max(1,Math.floor((end-first)/340));
    for(let i=first;i<end;i+=step){const index=indices?indices.getX(i):i;m.getVertexPosition(index,scratch).applyMatrix4(m.matrixWorld);box.expandByPoint(scratch)}
    return box;
  }
  function activeStructures(){return detail?detail.structures():character?character.structures():atlasIndex}
  function isolateStructure(id){
    const item=activeStructures().find(row=>row.id===id);if(!item)return;
    if(detail)detail.isolateStructure(id);else{isolated=item;syncVisibility()}
    frame('part',false);
  }
  function releaseStructure(){
    if(detail)detail.releaseStructure();else isolated=null;
    syncVisibility();if(focus==='part')frame(detail?'detail':'body',false);invalidate();
  }
  function setLight(value){
    if(!scenes[value])return;
    light=value;const p=scenes[light];
    lights.slice(0,3).forEach((l,i)=>l.color.setHex(p.colors[i]));scene.environmentRotation.y=p.angle;
    lights[0].position.fromArray(p.key);lights[1].position.fromArray(p.fill);lights[2].position.fromArray(p.edge);
    lights.forEach((l,i)=>l.intensity=p.powers[i]);scene.environmentIntensity=p.powers[4]*studio.environment;invalidate();
  }
  function setExposure(v){exposure=v;if(native)native.toneMappingExposure=1.02*v;invalidate()}
  function adjustMaterials(){
    for(const group of [parts.skin,parts.wardrobe]){
      if(!group)continue;
      for(const mesh of group.meshes){
        const mat=mesh.material;
        if(!materialDefaults.has(mat))materialDefaults.set(mat,{roughness:mat.roughness,normal:mat.normalScale?.clone(),color:mat.color?.clone()});
        const base=materialDefaults.get(mat);
        if(base.normal)mat.normalScale.copy(base.normal).multiplyScalar(studio.detail);
        if(group===parts.wardrobe){
          mat.roughness=clamp(base.roughness*studio.cloth/.75,.12,1);
          if(mesh.userData.garment==='lower'&&base.color){
            mat.color.copy(base.color);if(studio.pants==='black')mat.color.multiply(new THREE.Color('#707174'));
          }
        }
      }
    }
    for(const [m,base] of materials)m.roughness=finish==='satin'?Math.max(.26,base*.57):finish==='matte'?Math.min(1,base*1.15):base*.88;
    if(character)character.setAppearance({...actual,finish,detail:studio.detail,cloth:studio.cloth,pants:studio.pants});
    if(detail){detail.setFinish(finish);detail.setStudio?.(studio)}
  }
  function setFinish(value){finish=value;adjustMaterials();invalidate()}
  function setStudio(changes={}){
    Object.assign(studio,changes);
    if(changes.background!==undefined)host.style.background=studio.background||'';
    if(native){native.shadowMap.enabled=studio.shadows;resizePending=true}
    if(ground)ground.visible=studio.shadows&&!detail;
    setLight(light);adjustMaterials();invalidate();
  }
  // Median wrist-and-finger albedo in the supplied skin maps, measured on vertices
  // weighted to the hand. Match against the four authored hand texture blends.
  const measuredTones={female:2,male:0,sophia:0,mia:0,daniel:1,ethan:1};
  const importedTones=new WeakMap();
  function characterTone(){
    if(actual.variant!=='import'||!character)return measuredTones[actual.variant]??1;
    if(importedTones.has(character))return importedTones.get(character);
    const samples=[],uv=new THREE.Vector2(),tile=document.createElement('canvas');
    tile.width=tile.height=96;
    const ctx=tile.getContext('2d',{willReadFrequently:true});
    character.root.traverse(mesh=>{
      const mat=mesh.material,tex=mat?.map,skin=mesh.geometry?.attributes;
      if(!mesh.isSkinnedMesh||!tex?.image||!skin.uv||!skin.skinIndex||!skin.skinWeight)return;
      if(/cloth|sleeve|shirt|clothing|outfit/i.test((mesh.name||'')+' '+(mat.name||'')))return;
      const atHand=mesh.skeleton.bones.map(b=>/finger|thumb|index|middle|ring|pinky|wrist|hand/i.test(b.name));
      if(!atHand.some(Boolean))return;
      let pixels;
      try{ctx.drawImage(tex.image,0,0,96,96);pixels=ctx.getImageData(0,0,96,96).data}catch{return}
      tex.updateMatrix();
      for(let i=0;i<skin.uv.count;i+=Math.max(1,Math.floor(skin.uv.count/1000))){
        let weight=0;
        for(let k=0;k<4;k++)if(atHand[skin.skinIndex.getComponent(i,k)])weight+=skin.skinWeight.getComponent(i,k);
        if(weight<.6)continue;
        tex.transformUv(uv.fromBufferAttribute(skin.uv,i));
        const x=clamp(Math.floor(96*uv.x),0,95),y=clamp(Math.floor(96*uv.y),0,95),n=4*(y*96+x);
        if(pixels[n+3]>127)samples.push((.2126*pixels[n]+.7152*pixels[n+1]+.0722*pixels[n+2])/255);
      }
    });
    samples.sort((a,b)=>a-b);
    const v=samples[Math.floor(samples.length/2)]??.57,tone=v>.615?0:v>.515?1:v>.395?2:3;
    importedTones.set(character,tone);return tone;
  }
  function detailState(){return {...rawState,characterTone:characterTone()}}
  function handChannels(){return character?.getHandChannels?.()||rig.channels}
  function applyState(value){
    rawState=value;state=withHandEdits(value);
    rig.apply((detail||character)&&state.handSurfaceFrame?{...state,handSurfaceFrame:null}:state);
    if(character)character.applyState(state,rig);
    if(detail)detail.applyState(detailState(),handChannels());
    world.updateMatrixWorld(true);poseVersion++;
    if(focus!=='body'&&focusOrigin){
      const now=anchor(focus);
      // Keep the signing space framed as the head and shoulders move within it.
      if(!(focus==='torso' && state.followingCapture && !detail)){
        const delta=now.clone().sub(focusOrigin);controls.target.add(delta);camera.position.add(delta);
      }
      focusOrigin=now;
    }
    invalidate();
  }
  function nativeStats(){
    const meshes=[...(parts.skin?.meshes||[]),...(parts.wardrobe?.meshes||[])].filter(mesh=>mesh.visible);
    const expressions=new Set();
    let triangles=0;
    for(const mesh of meshes){
      triangles+=(mesh.geometry.index?.count||mesh.geometry.getAttribute('position').count)/3;
      for(const key of Object.keys(mesh.morphTargetDictionary||{}))if(['blink','brow','smile'].includes(key))expressions.add(key);
    }
    return {bones:rig.names.length,triangles:Math.round(triangles),expressions:expressions.size};
  }
  function actorInfo(){
    if(character){
      const info=character.info;
      const hasBody=info.joints.includes('pelvis')&&info.joints.includes('upperArm.R')&&info.joints.includes('thigh.L');
      const clips=hasBody?[...info.clips,...nativeClips.filter(c=>!info.clips.some(k=>k.id===c.id))]:info.clips;
      return {...info,clips,id:actual.variant,stats:character.stats?.()||info.stats,anatomyLabel:'Esquema del personaje'};
    }
    return {id:actual.variant,name:actual.variant==='female'?'Femenino':'Masculino',label:actual.variant==='female'?'Femenino':'Masculino',
      stats:nativeStats(),joints:JOINTS.map(j=>j.id),jointRows:JOINTS,outfits:nativeOutfits,clips:nativeClips,faceControls:FACE_CONTROLS.map(row=>row.id),anatomyLabel:'Atlas BodyParts3D'};
  }
  function point(id,out=new THREE.Vector3()){
    if(detail)return detail.jointWorld(id,out);
    if(character)return character.jointWorld(id,out);
    return rig.getJointWorld(id,out);
  }
  function comparisonJoint(id){
    const tip=/^(thumb|index|middle|ring|pinky)Tip\.([LR])$/.exec(id);
    if(!tip||detail||character)return point(id);
    const distal=tip[1]+'3.'+tip[2];
    return new THREE.Vector3().fromArray(rig.rest.get(distal).end).applyMatrix4(rig.getSkinMatrix(distal));
  }
  function middle(a,b,t=.5){
    const v=point(a),w=point(b);return v&&w?v.lerp(w,t):v||w;
  }
  function attachedCenter(side){
    const ids=['hand','index1','middle1','ring1','pinky1','thumb2','middle3','index3'],box=new THREE.Box3();
    for(const id of ids){const p=point(id+'.'+side);if(p)box.expandByPoint(p)}
    return box.isEmpty()?null:box.getCenter(new THREE.Vector3());
  }
  function anchor(key){
    if(detail){
      if(key==='joint'){const p=point(selected);if(p)return p}
      return detail.center(new THREE.Vector3());
    }
    let p;
    if(key==='joint')p=point(selected);
    if(key==='part'&&isolated)p=selectionBox().getCenter(new THREE.Vector3());
    if(key==='face'){p=middle('eye.L','eye.R')||point('head');if(p)p.add(new THREE.Vector3(0,-.015,-.035))}
    if(key==='torso'){
      p=middle('pelvis','neck',.58);
      if(feedback.signing){
        const hips=point('pelvis'),eyes=middle('eye.L','eye.R')||point('head');
        if(hips&&eyes)p=hips.lerp(eyes,.65);
      }
    }
    if(key==='feet'){p=middle('foot.R','foot.L');if(p)p.add(new THREE.Vector3(0,.018,.08))}
    if(key.startsWith('hand.'))p=attachedCenter(key.slice(-1));
    if(p)return p;
    if(character)return new THREE.Vector3(0,.88,0);
    const box=new THREE.Box3();for(const bone of BINDING)box.expandByPoint(point(bone.name));box.min.y=Math.min(0,box.min.y);box.max.y+=.08;
    return box.getCenter(new THREE.Vector3());
  }
  function viewExtent(){
    let span=focus==='body'?2.1:focus==='torso'?.94:focus==='face'?.355:.48;
    let horizontal=focus==='body'?.90:focus==='torso'?.72:focus==='face'?.26:.36;
    if(focus==='torso'&&feedback.signing){
      span=1.34;
      horizontal=1.20;
    }
    if(focus==='body'&&!detail){
      const l=point('hand.L'),r=point('hand.R');if(l&&r)horizontal=Math.max(horizontal,Math.abs(l.x-r.x)+.5);
    }
    if(detail){
      span=focus==='joint'?.105:detail.span()*1.24;horizontal=span*.9;
    }else if(focus.startsWith('hand.')){span=.27;horizontal=.2}
    else if(focus==='joint'){
      const entry=BINDING.find(b=>b.name===selected);
      span=entry?clamp(3.25*new THREE.Vector3().fromArray(entry.position).distanceTo(new THREE.Vector3().fromArray(entry.end)),.12,.78):.3;
      horizontal=span*.72;
    }else if(focus==='part'&&isolated){const size=selectionBox().getSize(new THREE.Vector3());span=Math.max(.085,size.length()*1.36);horizontal=size.x*1.4}
    return {span,horizontal};
  }
  function framingDistance(aspect){
    const span=Math.max(framing.span,framing.horizontal/(Math.max(.25,aspect)*.84));
    const padding=1+.06*clamp((.88-aspect)/.13,0,1);
    return span*padding/(2*Math.tan(Math.PI*camera.fov/360));
  }
  function frame(key=focus,reorient=true){
    focus=key;framing=viewExtent();
    const center=anchor(focus),distance=framingDistance(width/height),handView=key.startsWith('hand.');
    let v=camera.position.clone().sub(controls.target).normalize();
    if(reorient){
      const yaw=detail?(detailSide==='right'?-.65:.65):handView?(key.endsWith('R')?-.8:.8):focus==='face'?.14:.20;
      const pitch=detail?.18:focus==='feet'?.32:handView?.20:.045;
      v=new THREE.Vector3(yaw,pitch,1).normalize();
    }
    controls.target.copy(center);camera.position.copy(center).addScaledVector(v,distance);camera.up.set(0,1,0);controls.update();camera.lookAt(center);
    focusOrigin=focus==='body'?null:center.clone();invalidate();
  }
  async function setHandDetail(side){
    const ticket=++detailRequest;
    if(side==='L')side='left';if(side==='R')side='right';
    if(side===detailSide)return;
    if(!side){
      if(!detail)return;
      // Load the body atlas before releasing the detail so a failed download keeps the hand usable.
      if(mode==='anatomy'&&!character&&!parts.anatomy)await refresh(true);
      if(ticket!==detailRequest||disposed)return;
      retiredDetails.add(detail);detail.root.removeFromParent();detail=detailSide=null;
      syncVisibility();prune();poseVersion++;
      if(returnCamera){
        focus=returnCamera.focus;focusOrigin=returnCamera.anchor;framing=returnCamera.framing;
        const offset=returnCamera.position.sub(returnCamera.target);
        const scale=framingDistance(camera.aspect)/framingDistance(returnCamera.aspect);
        controls.target.copy(returnCamera.target);camera.position.copy(controls.target).addScaledVector(offset,scale);
        returnCamera=null;controls.update();applyState(rawState);
      }else frame('body');
      invalidate();return;
    }
    if(!['left','right'].includes(side))throw Error('Mano desconocida.');
    const {createHandDetail}=await import('./studio-hand-detail.js');
    const next=await createHandDetail({loader,renderer:native,side});
    if(ticket!==detailRequest||disposed){next.dispose();return}
    let mirror=null;
    if(!detail)returnCamera={focus,framing,aspect:camera.aspect,anchor:focusOrigin?.clone(),position:camera.position.clone(),target:controls.target.clone()};
    else{
      const offset=camera.position.clone().sub(controls.target),pan=controls.target.clone().sub(anchor(focus));
      offset.x*=-1;pan.x*=-1;
      mirror={offset,pan,keepDistance:focus==='detail'};
      const oldSuffix=detailSide==='right'?'.R':'.L',newSuffix=side==='right'?'.R':'.L';
      if(returnCamera?.focus==='hand'+oldSuffix){
        const view=returnCamera.position.clone().sub(returnCamera.target);view.x*=-1;
        returnCamera.focus='hand'+newSuffix;
        const target=id=>character?character.jointWorld(id,new THREE.Vector3()):rig.getJointWorld(id,new THREE.Vector3());
        const wrist=target('hand'+newSuffix),finger=target('middle1'+newSuffix);
        if(wrist&&finger){returnCamera.anchor=wrist.lerp(finger,.8);returnCamera.target.copy(returnCamera.anchor);returnCamera.position.copy(returnCamera.target).add(view)}
      }
      retiredDetails.add(detail);detail.root.removeFromParent();
    }
    detail=next;detailSide=side;world.add(detail.root);
    for(const [key,on] of Object.entries(layers))detail.showLayer(key,on);
    detail.setFinish(finish);detail.setStudio?.(studio);detail.applyState(detailState(),handChannels());
    syncVisibility();poseVersion++;world.updateMatrixWorld(true);frame('detail');
    if(mirror){
      if(mirror.keepDistance)controls.target.add(mirror.pan);
      else mirror.offset.setLength(camera.position.distanceTo(controls.target));
      camera.position.copy(controls.target).add(mirror.offset);controls.update();invalidate();
    }
    prune();
  }
  function resize(){
    resizePending=false;
    const w=host.clientWidth,h=host.clientHeight;if(!w||!h)return;
    const sizeChanged=w!==width||h!==height;
    const ratio=Math.min(studio.quality==='standard'?1:1.7,devicePixelRatio);
    if(native&&(sizeChanged||native.getPixelRatio()!==ratio))native.setDrawingBufferSize(w,h,ratio);
    if(sizeChanged){
      const aspect=w/h;
      if(aspect!==camera.aspect){
        const scale=framingDistance(aspect)/framingDistance(camera.aspect);
        const offset=camera.position.clone().sub(controls.target),distance=offset.length();
        if(distance>0)camera.position.copy(controls.target).add(offset.setLength(clamp(distance*scale,controls.minDistance,controls.maxDistance)));
      }
      width=w;height=h;camera.aspect=aspect;camera.updateProjectionMatrix();software?.setSize(w,h);
    }
    const overlayRatio=Math.min(2,devicePixelRatio),ow=Math.round(w*overlayRatio),oh=Math.round(h*overlayRatio);
    if(overlay.width!==ow||overlay.height!==oh){overlay.width=ow;overlay.height=oh}
  }
  const humanJoint=id=>!/^eye|^jaw|forearmTwist/.test(id);
  function drawRig(){
    const ctx=overlay.getContext('2d');const ratio=overlay.width/width;ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,width,height);projected.length=0;if(mode!=='rig'||!world.visible)return;
    const rows=detail?JOINTS.filter(j=>handJoint(j.id)&&j.id.endsWith(detailSide==='right'?'.R':'.L')):character?character.info.jointRows:JOINTS;
    const points=new Map();
    for(const row of rows){
      const p=point(row.id,scratch);if(!p)continue;
      p.project(camera);if(p.z>1||p.z< -1)continue;
      points.set(row.id,{id:row.id,x:(1+p.x)*width*.5,y:(1-p.y)*height*.5,depth:p.z});
    }
    ctx.lineCap='round';ctx.lineWidth=1.5;
    for(const row of rows){
      const a=points.get(row.id),b=points.get(row.parent);if(!a||!b||!humanJoint(row.id))continue;
      ctx.strokeStyle=row.id===selected?'#fff0d4':'#e6ac75';ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
    }
    for(const p of points.values()){
      const tiny=/thumb|index|middle|ring|pinky|toe|eye|jaw/.test(p.id);
      ctx.fillStyle=p.id===selected?'#fff5de':tiny?'#d9ae83':'#ecbf90';
      ctx.beginPath();ctx.arc(p.x,p.y,p.id===selected?5:tiny?(detail?3:1.65):3.2,0,Math.PI*2);ctx.fill();projected.push(p);
    }
  }
  function renderNow(){
    // Resizing a canvas clears its pixels. Commit dimensions and the new image
    // together; a ResizeObserver callback runs after the current animation frame.
    if(resizePending)resize();
    const n=state.capture?.support;
    const region=detailSide?(detailSide==='left'?2:3):({'hand.L':2,'hand.R':3,face:1,torso:state.followingCapture?undefined:0,feet:0})[focus];
    world.visible=!state.waitingForCapture && (!n || (region==null?n.some(Boolean):n[region]>0));
    scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);
    if(native)native.render(scene,camera);
    else{
      const meshes=detail?detail.meshes():character?character.meshes():mode==='anatomy'?parts.anatomy?.meshes||[]:[...(parts.skin?.meshes||[]),...(parts.wardrobe?.meshes||[])];
      software.render(world.visible?meshes.filter(m=>m.visible):[],camera,{light,exposure:exposure*(.72+.28*studio.environment),poseVersion,moving:playing||dragging,shadows:studio.shadows,groundShadow:world.visible&&studio.shadows&&!detail,maxSize:studio.quality==='standard'?660:undefined});
    }
    drawRig();inspectionHits=[];
    if(inspectionInput){
      if(inspectionVersion!==poseVersion){
        const {frame,capture,region,slot}=inspectionInput;
        inspection=inspectH553(frame,capture,comparisonJoint,{detailSide,region,slot});
        inspectionVersion=poseVersion;
      }
      if(world.visible)inspectionHits=drawH553(overlay.getContext('2d'),inspection,camera,width,height,inspectionInput.slot);
      const readout=!world.visible&&inspection.markers.length
        ?'La región encuadrada carece de observaciones. Elegí Cuerpo para ver los puntos disponibles.'
        :inspection.readout;
      if(readout!==inspectionReadout){inspectionReadout=readout;feedback.inspection?.(readout);}
    }
    dirty=false;
    if(recording){
      compose(recording);
      recording.dataset.frameIndex=String(rawState.sampleIndex??'');
      recording.dataset.timestampUs=String(rawState.sampleTime??'');
      recording.dataset.copy=String(!rawState.followingCapture);
      recording.dataset.notice=rawState.sampleNotice||'';
      recording.dataset.revision=String(1+Number(recording.dataset.revision||0));
      recording.dispatchEvent(new Event('avatar-rendered'));
    }
  }
  function compose(out){
    if(out.width!==canvas.width||out.height!==canvas.height){out.width=canvas.width;out.height=canvas.height;}
    const ctx=out.getContext('2d'),grad=ctx.createRadialGradient(out.width*.5,out.height*.4,0,out.width*.5,out.height*.4,Math.max(out.width,out.height)*.66);
    grad.addColorStop(0,'#595f5e');grad.addColorStop(1,'#2a3031');ctx.fillStyle=studio.background||grad;
    ctx.fillRect(0,0,out.width,out.height);ctx.globalAlpha=mode==='rig'?.35:1;ctx.drawImage(canvas,0,0);ctx.globalAlpha=1;ctx.drawImage(overlay,0,0,out.width,out.height);
  }
  function tick(now){
    frameId=0;if(disposed||contextLost||document.hidden||!awake)return;
    if(playing&&timeline){const delta=lastTime?Math.min(.3,(now-lastTime)/1000):0;timeline(delta)}
    lastTime=now;const moved=controls.update();
    if(dirty||moved)renderNow();if(playing||moved)invalidate();
  }
  controls.addEventListener('change',invalidate);controls.addEventListener('start',()=>{dragging=true});controls.addEventListener('end',()=>{dragging=false;invalidate()});
  document.addEventListener('visibilitychange',()=>{lastTime=0;if(!document.hidden)invalidate()},{signal:listeners.signal});
  canvas.addEventListener('pointerdown',e=>{pressed={x:e.clientX,y:e.clientY}});
  canvas.addEventListener('pointerup',e=>{
    if(!pressed||Math.hypot(e.clientX-pressed.x,e.clientY-pressed.y)>5)return;
    const box=canvas.getBoundingClientRect(),x=(e.clientX-box.left)/box.width,y=(e.clientY-box.top)/box.height;
    if(mode==='skin'&&inspectionInput){
      let closest=null,radius=e.pointerType==='touch'?12:8;
      for(const {m,xy} of inspectionHits){
        if(!xy)continue;
        const distance=Math.hypot(x*width-xy[0],y*height-xy[1]);
        if(distance<radius){closest=m.slot;radius=distance;}
      }
      if(closest!==null)feedback.point?.(closest);
    }
    if(mode==='rig'){let best=null;for(const p of projected){const d=Math.hypot(p.x-x*width,p.y-y*height);if(d<13&&(!best||d<best.d))best={id:p.id,d}}if(best)feedback.joint(best.id)}
    if(mode==='anatomy'){
      const entries=activeStructures();if(!entries.length)return;
      let hit;if(software)hit=software.pick(x,y);
      else{
        const rc=new THREE.Raycaster();rc.setFromCamera(new THREE.Vector2(2*x-1,1-2*y),camera);
        const meshes=[...new Set(entries.map(row=>row.mesh).filter(mesh=>mesh?.visible))];
        for(const mesh of meshes)if(mesh.isSkinnedMesh)mesh.computeBoundingSphere();
        hit=rc.intersectObjects(meshes,false)[0];
      }
      if(hit){
        const item=entries.find(row=>row.mesh===hit.object&&(row.start===undefined||hit.faceIndex>=row.start&&hit.faceIndex<row.start+row.count));
        if(item)feedback.structure(item);
      }
    }
  });
  if(native){
    canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();contextLost=true;feedback.message('El navegador está recuperando los gráficos 3D.')});
    canvas.addEventListener('webglcontextrestored',()=>{contextLost=false;invalidate()});
  }
  setLight(light);setExposure(1);rig.apply({pose:'neutral'});frame('body');resize();
  const observer=new ResizeObserver(()=>{resizePending=true;invalidate()});observer.observe(host);
  function dispose(){
    if(disposed)return;disposed=true;revision++;cancelAnimationFrame(frameId);controls.dispose();observer.disconnect();listeners.abort();
    detailRequest++;
    if(detail){retiredDetails.add(detail);detail.root.removeFromParent();detail=null}
    installCharacter(null);for(const kind of Object.keys(parts))install(kind,null);
    prune();rig.skeleton.dispose();env?.dispose();ground?.geometry.dispose();ground?.material.dispose();lights[0].shadow.dispose();
    native?.dispose();canvas.remove();overlay.remove();
  }
  try{await setAppearance(initialAppearance);frame('body');renderNow()}catch(error){dispose();throw error}
  return {engine:native?'WebGL 2':'Render por CPU',rig,load,actorInfo,handChannels,handDetailSide:()=>detailSide,setAppearance,setHandDetail,dispose,showMode,showLayer,setFinish,setLight,setStudio,setExposure,applyState,frame,
    handSurfaceStatus:()=>detail?detail.surfaceStatus():character?'':rig.surfaceStatus||'',
    setInspection(input){if(input===null&&inspectionInput===null)return;inspectionInput=input;inspection=null;inspectionVersion=-1;if(!input)inspectionReadout='';invalidate();},
    setVisible(value){awake=value;lastTime=0;if(awake)invalidate();else{cancelAnimationFrame(frameId);frameId=0;}},
    recordingCanvas(){recording??=document.createElement('canvas');renderNow();return recording;},
    releaseRecordingCanvas(){recording=null;},
    structures:activeStructures,isolateStructure,releaseStructure,select(id){selected=id;if(focus==='joint')frame('joint',false);invalidate()},
    zoom(factor){direction.copy(camera.position).sub(controls.target);const dist=clamp(direction.length()*factor,controls.minDistance,controls.maxDistance);camera.position.copy(controls.target).addScaledVector(direction.normalize(),dist);controls.update();invalidate()},
    flip(){direction.copy(camera.position).sub(controls.target);direction.x*=-1;direction.z*=-1;camera.position.copy(controls.target).add(direction);controls.update();invalidate()},
    play(on,callback){playing=on;timeline=callback;lastTime=0;invalidate()},
    async exportModel(kind,clip,duration){
      exporting++;
      try{
        if(activeTask)await activeTask;
        if(kind==='hand'||kind==='handAnatomy'){
          if(!detail)throw Error('Abrí el detalle de la mano para exportarla.');
          return await detail.exportModel(kind==='hand'?'skin':'anatomy');
        }
        if(character)return await character.exportModel(kind,clip,state);
        if((kind==='anatomy'||kind==='complete')&&!parts.anatomy)await load('anatomy');
        const {exportAvatar}=await import('./avatar-export.js');
        const skin={root:surface,meshes:[...parts.skin.meshes,...(parts.wardrobe?.meshes||[])].filter(m=>m.visible)};
        return await exportAvatar(THREE,rig,world,{...parts,skin},kind,layers,state,clip,isolated);
      }finally{exporting--;prune()}
    },
    async image(){renderNow();const out=document.createElement('canvas');compose(out);return new Promise(resolve=>out.toBlob(resolve,'image/png'))}
  };
}
