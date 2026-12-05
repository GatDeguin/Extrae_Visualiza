import { BINDING, SOLE } from './avatar-binding.js';
import {capturedSurfaceCues,applyCapturedRoll} from './capture-surface.js';
import {nativeSurfaceWeights} from './native-surface.js';
import {fitEyelids} from './eyelid-fit.js';
import {createArmContact} from './arm-contact.js';
import {bindJointTissue} from './joint-tissue.js';
import { POSES, MOVEMENTS, evaluatePose } from './avatar-poses.js';
export { POSES, MOVEMENTS };
export const FACE_CONTROLS=Object.freeze([
  {id:'blink',label:'Párpados',min:0,max:1,step:.01},
  {id:'smile',label:'Sonrisa',min:0,max:1,step:.01},
  {id:'brow',label:'Elevación de cejas',min:0,max:1,step:.01},
  {id:'jaw',label:'Apertura mandibular',min:0,max:1,step:.01},
  {id:'lookX',label:'Mirada horizontal',min:-1,max:1,step:.01},
  {id:'lookY',label:'Mirada vertical',min:-1,max:1,step:.01},
]);
const digits=['thumb','index','middle','ring','pinky'];
const fingerLabels=['Pulgar','Índice','Medio','Anular','Meñique'];
const jointLabels={pelvis:'Pelvis',spine:'Columna lumbar',chest:'Tórax inferior',upperChest:'Tórax superior',neck:'Base del cuello',neckUpper:'Cuello superior',head:'Cabeza',jaw:'Mandíbula',eye:'Ojo',clavicle:'Clavícula',scapula:'Escápula',upperArm:'Hombro',forearm:'Codo y antebrazo',forearmTwist:'Antebrazo distal',hand:'Muñeca',thigh:'Cadera',shin:'Rodilla',foot:'Tobillo',toes:'Dedos del pie'};
const toeLabels=['Hallux','Segundo dedo','Tercer dedo','Cuarto dedo','Quinto dedo'];
const levels=['proximal','media','distal'];
function jointInfo(row){
  const [base,side]=row.name.split('.');let region='tronco';let label=jointLabels[base];
  if(['neck','neckUpper','head','jaw','eye'].includes(base)) region='cabeza';
  if(['clavicle','scapula','upperArm','forearm','forearmTwist'].includes(base)) region='brazos';
  if(base==='hand') region='manos';
  if(['thigh','shin'].includes(base)) region='piernas';
  if(['foot','toes'].includes(base)) region='pies';
  const digit=digits.findIndex(x=>base.startsWith(x));
  if(digit!==-1){
    region='manos';const segment=Number(base.at(-1));
    const suffix=Number.isFinite(segment)?(digit===0?['metacarpiano','proximal','distal'][segment-1]:levels[segment-1]):'metacarpiano';
    label=fingerLabels[digit]+' · '+suffix;
  }
  const toe=base.match(/^toe(\d)_(\d)$/);
  if(toe){region='pies';label=toeLabels[Number(toe[1])-1]+' · '+(toe[1]==='1'&&toe[2]==='2'?'distal':levels[Number(toe[2])-1]);}
  const sideLabel=side==='L'?'izq.':side==='R'?'der.':'';
  return Object.freeze({...row,id:row.name,side:side||null,region,label:label+(sideLabel?' '+sideLabel:'')});
}
export const JOINTS=Object.freeze(BINDING.map(jointInfo));
const infoById=Object.fromEntries(JOINTS.map(j=>[j.id,j]));
const canonical=new Map(JOINTS.map(j=>[j.id.replace(/[^a-zA-Z0-9_]/g,'').toLowerCase(),j.id]));
export function canonicalJoint(name){return canonical.get(String(name??'').replace(/[^a-zA-Z0-9_]/g,'').toLowerCase())||null;}
function control(id,label,min,max){return Object.freeze({id,label,min,max,step:1});}
const flex=(min,max,label='Flexión')=>control('flex',label,min,max);
const side=(min,max,label='Inclinación lateral')=>control('side',label,min,max);
const twist=(min,max,label='Rotación axial')=>control('twist',label,min,max);
const axes={
  pelvis:[flex(-25,30,'Basculación'),side(-18,18),twist(-40,40)],
  spine:[flex(-16,30),side(-17,17),twist(-15,15)],chest:[flex(-14,25),side(-14,14),twist(-24,24)],
  upperChest:[flex(-10,15),side(-11,11),twist(-16,16)],
  neck:[flex(-28,30),side(-19,19),twist(-27,27)],neckUpper:[flex(-12,15),side(-12,12),twist(-21,21)],
  head:[flex(-21,25),side(-15,15),twist(-36,36)],jaw:[flex(0,30,'Apertura')],
  eye:[twist(-32,32,'Mirada horizontal'),flex(-23,23,'Mirada vertical')],
  clavicle:[control('lift','Elevación',-10,28),control('forward','Protracción',-18,24)],
  scapula:[control('lift','Rotación superior',-12,25),control('forward','Protracción',-14,18)],
  upperArm:[side(-57,105,'Abducción'),flex(-47,140),twist(-75,68,'Rotación interna')],
  forearm:[flex(-48,103),twist(-86,82,'Pronación')],forearmTwist:[twist(-30,30,'Pronación distal')],
  hand:[flex(-67,73,'Flexión palmar'),side(-23,32,'Desviación cubital')],
  thigh:[flex(-28,107),side(-25,44,'Abducción'),twist(-37,45,'Rotación interna')],
  shin:[flex(-5,134)],foot:[flex(-44,33,'Dorsiflexión'),side(-18,24,'Inversión')],
  toes:[flex(-25,56,'Extensión')],
};
for(const d of digits){
  axes[d+'Meta']=[flex(-4,15,'Ahuecamiento')];
  axes[d+'1']=[flex(d==='thumb'?-19:-21,d==='thumb'?44:88),side(d==='thumb'?-18:-16,d==='thumb'?46:20,d==='thumb'?'Oposición':'Separación')];
  axes[d+'2']=[flex(-8,d==='thumb'?57:95)];axes[d+'3']=[flex(-12,d==='thumb'?78:64)];
}
export function getJointControls(id){
  const base=(canonicalJoint(id)||'').split('.')[0];
  return axes[base] || (/^toe\d_\d$/.test(base)?[flex(-32,48,'Extensión')]:[]);
}
function clamp(n,min,max){return Math.max(min,Math.min(max,n));}
const rad=Math.PI/180;
const lateralFace={blink:['eyeBlinkLeft','eyeBlinkRight'],brow:['browOuterUpLeft','browOuterUpRight'],smile:['mouthSmileLeft','mouthSmileRight']};
export function hasRegionalBrow(motion){
  return ['browInnerUp','browInnerUpLeft','browInnerUpRight','browOuterUpLeft','browOuterUpRight'].some(key=>Number.isFinite(motion[key]));
}

// The native MakeHuman meshes are in the same metre-based bind frame as the
// skeleton, with anatomical left at positive X. A signed copy of each authored
// morph can express two independent sides without changing its symmetric form.
function addLateralFaceMorphs(THREE,mesh){
  const geometry=mesh.geometry,morphs=geometry.morphAttributes,base=geometry.attributes.position;
  if(!geometry.morphTargetsRelative||!morphs.position||!base)return;
  for(const key of Object.keys(lateralFace)){
    const index=mesh.morphTargetDictionary[key],name=key+'.asymmetry';
    if(index===undefined||mesh.morphTargetDictionary[name]!==undefined)continue;
    let next=morphs.position.findIndex(attribute=>attribute.name===name);
    if(next<0){
      next=morphs.position.length;
      for(const attributes of Object.values(morphs)){
        const src=attributes[index];
        const values=new Float32Array(src.count*src.itemSize);
        for(let i=0;i<src.count;i++){
          // Blend the two lip corners smoothly through the central 12 mm.
          const side=2*THREE.MathUtils.smoothstep(base.getX(i),-.006,.006)-1;
          for(let j=0;j<src.itemSize;j++)values[i*src.itemSize+j]=side*src.getComponent(i,j);
        }
        const attr=new THREE.BufferAttribute(values,src.itemSize);attr.name=name;
        attributes.push(attr);
      }
    }
    mesh.morphTargetDictionary[name]=next;mesh.morphTargetInfluences[next]=0;
  }
}

function captureFaceSides(face,capture,blends){
  for(const [key,[left,right]] of Object.entries(lateralFace)){
    let delta=0;
    const hasLeft=Number.isFinite(blends[left]),hasRight=Number.isFinite(blends[right]);
    if(hasLeft && hasRight){
      // Inner brow elevation is the common third channel in capturePose().
      const outer=key==='brow' && Number.isFinite(blends.browInnerUp) ? 2/3 : 1;
      const room=Math.min(face[key],1-face[key]);
      delta=clamp((blends[left]-blends[right])*outer/2,-room,room);
    }else if(capture?.faceMotion && (hasLeft||hasRight) && key!=='brow'){
      // A one-sided observation must not close both eyelids or pull both
      // mouth corners. During playback a briefly lost side can be held.
      face[key]=((blends[left]??0)+(blends[right]??0))/2;
      delta=((blends[left]??0)-(blends[right]??0))/2;
    }
    face[key+'.asymmetry']=delta;
  }
}

/** Bind source geometry at the origin in metres; parent the rig root alongside it. */
export function createAvatarRig(THREE,{rest=BINDING,eyelidVariant=null}={}){
  const root=new THREE.Group();root.name='AvatarRig';
  const names=rest.map(j=>j.name),bones={},points={},ends={},parents={},restLocal={};
  const byName=new Map(rest.map(j=>[j.name,j]));
  const vector=(a)=>new THREE.Vector3().fromArray(a);
  for(const row of rest){points[row.name]=vector(row.position);ends[row.name]=vector(row.end);parents[row.name]=row.parent;}
  for(const row of rest){
    const bone=new THREE.Bone();bone.name=row.name;bone.userData.jointId=row.name;
    bone.position.copy(points[row.name]);
    if(row.parent){bone.position.sub(points[row.parent]);bones[row.parent].add(bone);}else root.add(bone);
    bones[row.name]=bone;restLocal[row.name]=bone.position.clone();
  }
  root.updateMatrixWorld(true);
  const skeleton=new THREE.Skeleton(names.map(k=>bones[k]));
  const boundSkeletons=new Set([skeleton]),boundMeshes=new Set(),morphs=new Map(),surfaceDetails=new Set();
  const faceSurfaceMeshes=new Set();
  const jointTissue=new Map();
  const X=new THREE.Vector3(1,0,0),Y=new THREE.Vector3(0,1,0),Z=new THREE.Vector3(0,0,1);
  const longitudinal=(a,b)=>points[b].clone().sub(points[a]).normalize();
  const skinnedAxes={},handBasis={},elbowAngle={};
  for(const name of names){
    const [base,sideId]=name.split('.');
    const s=sideId==='R'?-1:1;
    const around=(axis,sign=1)=>axis.clone().multiplyScalar(sign);
    let data={side:around(Z,-1),flex:X,twist:Y};
    if(['clavicle','scapula'].includes(base)) data={lift:around(Z,s),forward:around(Y,-s)};
    if(base==='jaw') data={flex:X};
    if(base==='eye') data={twist:Y,flex:around(X,-1)};
    if(base==='upperArm'||base==='forearm'||base==='forearmTwist'){
      const across=longitudinal('upperArm.'+sideId,'forearm.'+sideId),distal=longitudinal('forearm.'+sideId,'hand.'+sideId);
      const hinge=across.clone().cross(distal).normalize();
      if(base==='upperArm') data={side:around(Z,s),flex:across.clone().cross(Z).normalize(),twist:around(across,s)};
      if(base==='forearm'){data={flex:hinge,twist:around(distal,s)};elbowAngle[name]=Math.acos(clamp(across.dot(distal),-1,1))/rad;}
      if(base==='forearmTwist') data={twist:around(distal,s)};
    }
    if(base==='hand'||digits.some(d=>base.startsWith(d))){
      const suffix='.'+sideId;
      const long=longitudinal('hand'+suffix,'middle1'+suffix);
      const width=longitudinal('index1'+suffix,'pinky1'+suffix);
      width.addScaledVector(long,-width.dot(long)).normalize();
      const palm=width.clone().cross(long).normalize().multiplyScalar(s);
      if(base==='hand'){
        data={side:long.clone().cross(width).normalize(),flex:around(width,s)};
        const dorsal=palm.clone().negate(); const x=long.clone().cross(dorsal).normalize();
        handBasis[sideId]=new THREE.Matrix4().makeBasis(x,long,dorsal);
      }else if(base.startsWith('thumb')){
        const tangent=ends[name].clone().sub(points[name]).normalize();
        const target=points['pinky1'+suffix].clone().sub(points['thumb1'+suffix]).normalize();
        const flexAxis=tangent.clone().cross(target).normalize();
        data={side:tangent.clone().cross(palm).normalize(),flex:flexAxis};
      }else{
        const tangent=ends[name].clone().sub(points[name]).normalize();
        const curl=tangent.clone().cross(palm).normalize();
        const spread=base.startsWith('index')?-1:base.startsWith('middle')?-.45:1;
        data={side:around(palm,spread*s),flex:curl};
      }
    }
    if(base==='thigh') data={side:around(Z,s),flex:around(X,-1),twist:around(longitudinal(name,'shin.'+sideId),s)};
    if(base==='shin') data={flex:X};
    if(base==='foot') data={flex:around(X,-1),side:around(Z,s)};
    if(base==='toes'||/^toe\d_\d$/.test(base)) data={flex:around(X,-1)};
    skinnedAxes[name]=data;
  }
  const plantar=SOLE.map(([point,weights])=>weights.filter(([id])=>bones[id]).map(([id,value])=>({id,value,local:vector(point).sub(points[id])})));
  const tmpQ=new THREE.Quaternion(),worldPoint=new THREE.Vector3(),toRig=new THREE.Matrix4();
  const skinRest=new THREE.Matrix4(),tmpHand=new THREE.Matrix4();
  const distalLinks=['L','R'].map(s=>digits.map(d=>{
    const id=d+'3.'+s;
    return bones[id]?{bone:bones[id],axis:ends[id].clone().sub(points[id]).normalize()}:null;
  }));
  let lashValues=null;
  const api={root,bones,names,skeleton,parents,faceValues:{},muscleValues:{},channels:{},apply,bindScene,unbindScene,getJointWorld,getHandAttachment,pickJoint,
    faceValuesFor:mesh=>mesh.name==='Pestañas'&&lashValues?lashValues:api.faceValues,
    get eyelidVariant(){return faceSurfaceMeshes.size?boundVariant:eyelidVariant;},
    hasFaceSurface:mesh=>faceSurfaceMeshes.has(mesh),
    getJointControls, getJointInfo:(id)=>infoById[canonicalJoint(id)],getSkinMatrix,rest:byName};
  let solveContact,boundVariant='male';
  function apply(state={}){
    for(const tissue of jointTissue.values())tissue.restore();
    const result=evaluatePose(state);const channels=result.channels;
    const followLids=state.capture?.support?.[1] && state.face?.followExpression!==false &&
      Math.abs(result.face.blink-(state.capture.face?.blink??0))<1e-6;
    captureFaceSides(result.face,state.capture,result.faceMotion);
    lashValues=null;
    if(followLids && state.capture.eyelidAperture && api.eyelidVariant && state.faceSurface!==false){
      // Start from the actual left and right morph weights. The eye that
      // lacks a contour keeps its expression, including a unilateral wink.
      const base=result.face.blink,side=result.face['blink.asymmetry'];
      const fitted=fitEyelids(api.eyelidVariant,state.capture.eyelidAperture,{
        ...result.faceMotion,eyeBlinkLeft:base+side,eyeBlinkRight:base-side
      });
      result.face.blink=(fitted.eyeBlinkLeft+fitted.eyeBlinkRight)/2;
      result.face['blink.asymmetry']=(fitted.eyeBlinkLeft-fitted.eyeBlinkRight)/2;
      result.faceMotion=fitted;
      const left=fitted.eyelashBlinkLeft??fitted.eyeBlinkLeft,right=fitted.eyelashBlinkRight??fitted.eyeBlinkRight;
      lashValues={...result.face,blink:(left+right)/2,'blink.asymmetry':(left-right)/2};
    }
    for(const s of ['L','R']){
      const upper=channels['upperArm.'+s]||{};
      const lift=Math.max(0,(upper.side||0)-16)*.18+Math.max(0,(upper.flex||0)-66)*.13;
      if(lift>0){
        const clav=channels['clavicle.'+s]||(channels['clavicle.'+s]={});clav.lift=(clav.lift||0)+lift*.65;
        const scap=channels['scapula.'+s]||(channels['scapula.'+s]={});scap.lift=(scap.lift||0)+lift*.35;
      }
      // The radial rotation increases from the elbow to the distal forearm.
      const fore=channels['forearm.'+s];
      if(fore?.twist){
        const angle=clamp(fore.twist,-86,82);
        const distal=channels['forearmTwist.'+s]||(channels['forearmTwist.'+s]={});
        distal._drivenTwist=angle*.74;fore.twist=angle*.26;
      }
    }
    for(const id of names){
      const bone=bones[id],tracked=state.capture?.rotations[id]&&!state.handTargets?.[id];
      const row=tracked?state.adjustments?.[id]:channels[id];
      if(tracked)bone.quaternion.fromArray(state.capture.rotations[id]);else bone.quaternion.identity();
      if(tracked&&state.capture.channels[id])channels[id]={...state.capture.channels[id],flex:state.capture.channels[id].flex+(row?.flex||0)};
      bone.scale.set(1,1,1);bone.position.copy(restLocal[id]);
      if(!row) continue;
      for(const control of getJointControls(id)){
        let min=control.min,max=control.max;
        if(elbowAngle[id] && control.id==='flex'){min=-elbowAngle[id];max=146-elbowAngle[id];}
        const value=clamp(row[control.id]||0,min,max)+(control.id==='twist'?(row._drivenTwist||0):0);
        const axis=skinnedAxes[id][control.id];
        if(axis && value) bone.quaternion.multiply(tmpQ.setFromAxisAngle(axis,value*rad));
      }
    }
    // These small translations are in the head's authored local frame.
    // Teeth and the mandibular skin follow the same jaw joint.
    const fm=result.faceMotion;
    bones.jaw.position.x+=.006*((fm.jawLeft??0)-(fm.jawRight??0));
    bones.jaw.position.z+=.006*(fm.jawForward??0);
    api.surfaceStatus='';
    const hands=[null,null];
    if(state.handSurfaceFrame&&state.capture){
      const counts=['left','right'].map((side,i)=>{
        const cues=state.hands?.[side]?.enabled?null:capturedSurfaceCues(state.handSurfaceFrame,side);
        hands[i]=cues;
        return applyCapturedRoll(distalLinks[i],cues,tmpQ);
      });
      if(counts.some(Boolean))api.surfaceStatus='Giro distal estimado en el personaje · mano izq. '+counts[0]+'/5 · mano der. '+counts[1]+'/5';
    }
    if(surfaceDetails.size){
      const weights=nativeSurfaceWeights(state.capture?state.handSurfaceFrame:null,hands,state.faceSurface===false?{}:fm);
      for(const applyDetail of surfaceDetails)applyDetail(weights);
    }
    const b=result.breath; bones.chest.scale.set(1+.007*b,1+.0015*b,1+.009*b);
    bones.pelvis.position.x+=result.shiftX;
    root.updateWorldMatrix(true,true);
    let offset=0;
    if(state.ground!==false){
      // Weighted underside landmarks keep toes or heel on the floor during changing stance.
      // Evaluate in rig coordinates so a caller's own scene positioning is preserved.
      toRig.copy(root.matrixWorld).invert();let low=Infinity;
      for(const probe of plantar){
        if(!probe.length) continue;
        let y=0;
        for(const p of probe){worldPoint.copy(p.local).applyMatrix4(bones[p.id].matrixWorld).applyMatrix4(toRig);y+=p.value*worldPoint.y;}
        low=Math.min(low,y);
      }
      if(Number.isFinite(low)){offset=-low;bones.pelvis.position.y+=offset;root.updateWorldMatrix(false,true);}
    }
    api.contactRotations={};
    for(const side of ['L','R'])bones['forearm.'+side].userData.bicepsWeight=clamp((channels['forearm.'+side]?.flex||0)/78,0,1);
    if(state.avoidIntersections && state.capture){
      solveContact??=createArmContact(bones,byName);
      api.contactRotations=solveContact(state.contactVariant??state.variant??boundVariant,state,
        !![...jointTissue.keys()].find(mesh=>mesh.name==='Piel'));
    }
    for(const active of boundSkeletons) active.update();
    const muscles={};
    for(const side of ['L','R']){
      const ankle=channels['foot.'+side]?.flex||0;
      const knee=channels['shin.'+side]?.flex||0,hip=channels['thigh.'+side]?.flex||0;
      // Flexion displaces the biceps belly; only loaded knee flexion recruits the extensor volume.
      muscles['biceps.'+side]=bones['forearm.'+side].userData.bicepsWeight;
      muscles['calf.'+side]=clamp(-ankle/29+Math.max(0,channels['toes.'+side]?.flex||0)/85,0,1);
      const loaded=clamp((hip+9)/56,0,1);
      muscles['quadriceps.'+side]=clamp(knee/93,0,1)*loaded;
    }
    const regionalBrow=state.faceSurface!==false&&hasRegionalBrow(fm);
    api.faceValues=result.face;
    for(const [mesh,targets] of morphs){
      const face=api.faceValuesFor(mesh);
      for(const [key,index] of targets){
        const sculptedBrow=regionalBrow&&faceSurfaceMeshes.has(mesh)&&key.startsWith('brow');
        mesh.morphTargetInfluences[index]=sculptedBrow?0:face[key]??muscles[key]??0;
      }
    }
    for(const tissue of jointTissue.values())tissue.apply(state.avoidIntersections===true&&!!state.capture);
    result.muscles=muscles;api.muscleValues=muscles;
    // Cached bounds from a different pose can otherwise discard valid ray hits.
    for(const mesh of boundMeshes){mesh.boundingSphere=null;mesh.boundingBox=null;}
    api.faceMotion=fm;api.channels=channels;api.floorOffset=offset;
    return {...result,floorOffset:offset};
  }
  function getJointWorld(name,target=new THREE.Vector3()){
    const id=canonicalJoint(name);return bones[id]?bones[id].getWorldPosition(target):null;
  }
  function getSkinMatrix(name,target=new THREE.Matrix4()){
    const id=canonicalJoint(name);if(!bones[id]) return null;
    skinRest.makeTranslation(-points[id].x,-points[id].y,-points[id].z);
    return target.multiplyMatrices(bones[id].matrixWorld,skinRest);
  }
  function getHandAttachment(side,target=new THREE.Matrix4()){
    const s=String(side).toLowerCase();const id=['l','left','izquierda'].includes(s)?'L':'R';
    tmpHand.copy(bones['hand.'+id].matrixWorld);return target.multiplyMatrices(tmpHand,handBasis[id]);
  }
  const bindings=new WeakMap();
  function bindScene(scene){
    if(bindings.has(scene)) return bindings.get(scene).summary;
    if(['female','male'].includes(scene.userData.variant))boundVariant=scene.userData.variant;
    if(scene.applySurfaceDetail)surfaceDetails.add(scene.applySurfaceDetail);
    const localMeshes=[],localSkeletons=new Map();let missing=0;
    scene.updateWorldMatrix(true,true);
    scene.traverse(mesh=>{
      if(!mesh.isMesh) return;
      if(scene.hasFaceSurface)faceSurfaceMeshes.add(mesh);
      if(mesh.morphTargetDictionary && mesh.morphTargetInfluences){
        if(['female','male'].includes(scene.userData.variant))addLateralFaceMorphs(THREE,mesh);
        const targets=[];
        for(const [key,index] of Object.entries(mesh.morphTargetDictionary)){
          const normalized=key.toLowerCase();
          const muscle=normalized.match(/^(biceps|calf|quadriceps)[._-]?([lr])$/);
          if(muscle) targets.push([muscle[1]+'.'+muscle[2].toUpperCase(),index]);
          else if(/^(blink|smile|brow)(\.asymmetry)?$/.test(normalized))targets.push([normalized,index]);
        }
        if(targets.length) morphs.set(mesh,targets);
      }
      localMeshes.push(mesh);
      if(!mesh.isSkinnedMesh) return;
      const original=mesh.skeleton;
      if(!localSkeletons.has(original)){
        const joints=original.bones.map(bone=>{
          const name=canonicalJoint(bone.userData?.jointId)||canonicalJoint(bone.userData?.name)||canonicalJoint(bone.name);
          if(!name)missing++;
          return bones[name]||bone;
        });
        const shared=new THREE.Skeleton(joints,original.boneInverses.map(m=>m.clone()));localSkeletons.set(original,shared);boundSkeletons.add(shared);
      }
      mesh.bind(localSkeletons.get(original),mesh.bindMatrix);mesh.frustumCulled=false;boundMeshes.add(mesh);
      if(['male','female'].includes(scene.userData.variant)){
        const tissue=bindJointTissue(THREE,mesh,bones,byName);
        if(tissue)jointTissue.set(mesh,tissue);
      }
    });
    const summary={meshes:localMeshes.filter(m=>m.isSkinnedMesh).length,missing};
    bindings.set(scene,{localMeshes,localSkeletons,summary});return summary;
  }
  function unbindScene(scene){
    const group=bindings.get(scene);if(!group)return;
    if(scene.applySurfaceDetail){scene.applySurfaceDetail({});surfaceDetails.delete(scene.applySurfaceDetail);}
    for(const mesh of group.localMeshes){
      const tissue=jointTissue.get(mesh);
      if(tissue){tissue.restore();tissue.apply(false);jointTissue.delete(mesh);}
      faceSurfaceMeshes.delete(mesh);morphs.delete(mesh);boundMeshes.delete(mesh);
    }
    for(const sk of group.localSkeletons.values()){boundSkeletons.delete(sk);sk.dispose();}
    bindings.delete(scene);
  }
  function pickJoint(intersection){
    const mesh=intersection?.object,face=intersection?.face;
    if(!mesh?.isSkinnedMesh||!face) return null;
    const p=mesh.worldToLocal(intersection.point.clone());const verts=[face.a,face.b,face.c];
    const [a,b,c]=verts.map(i=>mesh.getVertexPosition(i,new THREE.Vector3()));
    const bary=THREE.Triangle.getBarycoord(p,a,b,c,new THREE.Vector3());if(!bary) return null;
    const weights=mesh.geometry.getAttribute('skinWeight'),indices=mesh.geometry.getAttribute('skinIndex');
    const votes={};
    for(let j=0;j<3;j++) for(let k=0;k<4;k++){
      const bone=mesh.skeleton.bones[indices.getComponent(verts[j],k)];
      const id=canonicalJoint(bone?.name);if(id)votes[id]=(votes[id]||0)+bary.getComponent(j)*weights.getComponent(verts[j],k);
    }
    return Object.keys(votes).sort((a,b)=>votes[b]-votes[a])[0]||null;
  }
  return api;
}
