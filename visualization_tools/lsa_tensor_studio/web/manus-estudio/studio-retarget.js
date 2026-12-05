import * as T from './vendor/three.core.min.js';
import {canonicalJoint, createAvatarRig, JOINTS} from './avatar-rig.js';
import {canonical} from './personajes/contract.mjs';
import {aim} from './lsa-capture.js';

const vec=()=>new T.Vector3(), quat=()=>new T.Quaternion();
const finger=/^(thumb|index|middle|ring|pinky)[123]\.[LR]$/;
const central={pelvis:['hips','hip','pelvis'],spine:['spine','spine01'],chest:['spine1','chest'],upperChest:['spine2','upperchest'],neck:['neck','neck1'],head:['head'],jaw:['jaw','bip01mjaw']};
const limbs={clavicle:['shoulder','clavicle'],upperArm:['arm','upperarm'],forearm:['forearm','lowerarm'],hand:['hand','wrist'],thigh:['upleg','thigh','upperleg'],shin:['leg','calf','lowerleg'],foot:['foot','ankle'],toes:['toebase','toe'],eye:['eye']};
const lookup=new Map();
for(const [id,names] of Object.entries(central))for(const n of names)lookup.set(n,id);
for(const [side,code] of [['left','L'],['right','R']]){
  for(const [id,names] of Object.entries(limbs)){
    for(const n of names)for(const key of [side+n,n+side,code.toLowerCase()+n,n+code.toLowerCase()])lookup.set(key,id+'.'+code);
  }
  for(const digit of ['thumb','index','middle','ring','pinky'])for(let n=1;n<=3;n++){
    for(const spelling of digit==='pinky'?['pinky','little']:[digit]){
      for(const key of [side+'hand'+spelling+n,side+spelling+n,spelling+n+side])lookup.set(key,digit+n+'.'+code);
    }
  }
}
function boneId(bone){return canonicalJoint(bone.userData.jointId||bone.name)||lookup.get(canonical(bone.name));}
const hierarchy=new Map(JOINTS.map(row=>[row.id,row]));
function follow(id){
  const [name,side]=id.split('.'),suffix=side?'.'+side:'';
  const digit=name.match(/(thumb|index|middle|ring|pinky)([123])/);
  if(digit)return digit[2]==='3'?null:digit[1]+(Number(digit[2])+1)+suffix;
  const next={pelvis:'spine',spine:'chest',chest:'upperChest',upperChest:'neck',neck:'head',clavicle:'upperArm',upperArm:'forearm',forearm:'hand',hand:'middle1',thigh:'shin',shin:'foot',foot:'toes'};
  return next[name]?next[name]+suffix:null;
}
function frame(id,nodes){
  const p=nodes.get(id);if(!p)return quat();
  const position=n=>n.getWorldPosition(vec());
  const side=id.split('.')[1],next=nodes.get(follow(id));
  const child=next||p.children.find(b=>b.isBone);
  let tangent=child?position(child).sub(position(p)):null;
  if(!tangent||tangent.lengthSq()<1e-8)tangent=p.parent?.isBone?position(p).sub(position(p.parent)):vec().set(0,1,0);
  tangent.normalize();
  let normal=vec().set(0,0,1);
  if(side&&(finger.test(id)||id.startsWith('hand.'))){
    const joints=['hand.','middle1.','index1.','pinky1.'].map(prefix=>nodes.get(prefix+side));
    if(joints.every(Boolean)){
      const [wrist,middle,index,pinky]=joints.map(position);
      normal=pinky.sub(index).cross(middle.sub(wrist)).normalize().multiplyScalar(side==='R'?-1:1);
    }
  }
  if(Math.abs(normal.dot(tangent))>.96)normal=vec().set(0,1,0);
  if(Math.abs(normal.dot(tangent))>.96)normal=vec().set(1,0,0);
  const right=vec().crossVectors(tangent,normal).normalize();
  return quat().setFromRotationMatrix(new T.Matrix4().makeBasis(right,tangent,vec().crossVectors(right,tangent)));
}
function localFrame(id,nodes){
  return nodes.get(id).getWorldQuaternion(quat()).invert().multiply(frame(id,nodes));
}
function angleVector(q,target){
  const k=q.w<0?-1:1,mag=Math.hypot(q.x,q.y,q.z);
  return target.set(q.x*k,q.y*k,q.z*k).multiplyScalar(mag?2*Math.atan2(mag,Math.abs(q.w))/mag/T.MathUtils.DEG2RAD:0);
}
let calibrations;
function nativeReferences(){
  if(calibrations)return calibrations;
  const neutral=createAvatarRig(T),motions=createAvatarRig(T);neutral.apply({pose:'neutral'});
  const sourceMap=new Map(Object.entries(neutral.bones)),fingers=neutral.names.filter(id=>finger.test(id)),axes=new Map();
  for(const control of ['flex','side']){
    motions.apply({pose:'neutral',adjustments:Object.fromEntries(fingers.map(id=>[id,{[control]:1}]))});
    for(const id of fingers){
      const delta=neutral.bones[id].quaternion.clone().invert().multiply(motions.bones[id].quaternion);
      if(!axes.has(id))axes.set(id,{});
      axes.get(id)[control]=angleVector(delta,vec()).normalize();
    }
  }
  motions.skeleton.dispose();
  return calibrations={neutral,sourceMap,axes};
}
export function createRetarget(root,bones,bodyHeight){
  const {neutral,sourceMap,axes}=nativeReferences();
  const ids=new Map(),byId=new Map(),rows=[],rules=[],hands={},q=quat(),tmp=quat(),p=vec();
  for(const bone of bones){
    const canonicalId=boneId(bone);
    const id=canonicalId&&!byId.has(canonicalId)?canonicalId:'raw:'+bones.indexOf(bone);
    byId.set(id,bone);ids.set(bone,id);
  }
  const neutralLocal=new Map(bones.map(b=>[b,b.quaternion.clone()]));
  for(const [id,bone] of byId){
    let parent=bone.parent;while(parent&&!ids.has(parent))parent=parent.parent;
    const native=hierarchy.get(id);
    rows.push({id,label:native?.label||bone.userData.name||bone.name||'Hueso',parent:ids.get(parent)||null,raw:!native});
    if(!native)continue;
    const source=neutral.bones[id],destToBody=localFrame(id,byId),sourceToBody=localFrame(id,sourceMap);
    const align=destToBody.multiply(sourceToBody.invert());
    // Fold unmapped bones (neckUpper, scapula, forearmTwist, metacarpals)
    // into the next mapped child, before translating the rotation to its authored bone axes.
    let previous=source.parent;
    while(previous?.isBone&&!byId.has(previous.name))previous=previous.parent;
    const parentId=previous?.isBone?previous.name:null;
    const reference=source.getWorldQuaternion(quat());if(parentId)reference.premultiply(previous.getWorldQuaternion(quat()).invert());
    rules.push({id,bone,parentId,referenceInv:reference.invert(),align,unalign:align.clone().invert()});
  }
  const pelvis=byId.get('pelvis'),nativePelvis=neutral.bones.pelvis,neutralHip=nativePelvis.position.clone();
  const pelvisInv=pelvis?.parent?.matrixWorld.clone().invert();
  const nativeChest=neutral.bones.chest,sole=[];
  // Anchor each heel and forefoot to its own rig in the neutral standing pose.
  for(const side of ['L','R']){
    const ankle=byId.get('foot.'+side),toes=byId.get('toes.'+side);
    if(!ankle||!toes)continue;
    const heel=ankle.getWorldPosition(vec()),tip=toes.getWorldPosition(vec());
    const along=tip.clone().sub(heel);along.y=0;along.normalize();
    heel.addScaledVector(along,-.03);tip.addScaledVector(along,.035);heel.y=tip.y=0;
    sole.push([ankle,ankle.worldToLocal(heel)],[toes,toes.worldToLocal(tip)]);
  }
  const scale=bodyHeight/1.75;
  // Rocketbox and native arms have different resting elbow angles. Transferring
  // local rotations alone cannot preserve measured world-space link directions.
  const captureLinks=[];
  function addLink(id,a,b,c,d) {
    if(![id,a,b,...(c?[c,d]:[])].every(n=>byId.has(n)))return;
    captureLinks.push({id,bone:byId.get(id),a,b,c,d});
  }
  addLink('pelvis','thigh.R','thigh.L','pelvis','neck');
  addLink('chest','upperArm.R','upperArm.L','pelvis','neck');
  addLink('head','eye.R','eye.L','head','eye.R');
  for(const side of ['L','R']){
    const s=n=>n+'.'+side;
    addLink(s('upperArm'),s('upperArm'),s('forearm'),s('forearm'),s('hand'));
    addLink(s('forearm'),s('forearm'),s('hand'));
    addLink(s('hand'),s('hand'),s('middle1'),s('pinky1'),s('index1'));
    for(const d of ['thumb','index','middle','ring','pinky'])for(let j=1;j<=2;j++)addLink(s(d+j),s(d+j),s(d+(j+1)));
    addLink(s('thigh'),s('thigh'),s('shin'),s('shin'),s('foot'));
    addLink(s('shin'),s('shin'),s('foot'));
    addLink(s('foot'),s('foot'),s('toes'));
  }
  const delta=(a,b)=>b.getWorldPosition(vec()).sub(a.getWorldPosition(vec()));
  function drive(rig,state,originalClip,rawOffsets=state.adjustments||{}){
    for(const r of rules){
      const {id,bone,parentId}=r,source=rig.bones[id];
      source.getWorldQuaternion(q);if(parentId)q.premultiply(rig.bones[parentId].getWorldQuaternion(tmp).invert());
      q.premultiply(r.referenceInv);
      const delta=q.premultiply(r.align).multiply(r.unalign);
      if(state.handTargets?.[id])bone.quaternion.copy(neutralLocal.get(bone));
      bone.quaternion.multiply(delta).normalize();
      if(finger.test(id)){
        if(!originalClip||state.handTargets?.[id])hands[id]={...rig.channels[id]};
        else{
          const inSource=q.copy(neutralLocal.get(bone)).invert().multiply(bone.quaternion).premultiply(r.unalign).multiply(r.align);
          const rot=angleVector(inSource,p),axis=axes.get(id),base=neutral.channels[id]||{};
          const projFlex=rot.dot(axis.flex),projSide=rot.dot(axis.side),overlap=axis.flex.dot(axis.side),det=1-overlap*overlap;
          hands[id]={flex:(base.flex||0)+(projFlex-overlap*projSide)/Math.max(.001,det),side:(base.side||0)+(projSide-overlap*projFlex)/Math.max(.001,det)};
        }
      }
    }
    const chest=byId.get('chest');
    if(chest)chest.scale.multiply(p.copy(rig.bones.chest.scale).divide(nativeChest.scale));
    if(pelvisInv){
      p.copy(rig.bones.pelvis.position).sub(neutralHip).multiplyScalar(scale);
      const e=pelvisInv.elements,x=p.x,y=p.y,z=p.z;
      pelvis.position.add(p.set(e[0]*x+e[4]*y+e[8]*z,e[1]*x+e[5]*y+e[9]*z,e[2]*x+e[6]*y+e[10]*z));
    }
    const contacts=state.avoidIntersections===true?rig.contactRotations:null;
    if(state.capture)for(const {id,bone,a,b,c,d} of captureLinks){
      if(!state.capture.rotations[id]&&!contacts?.[id])continue;
      aim(bone,delta(byId.get(a),byId.get(b)),delta(rig.bones[a],rig.bones[b]),
        c&&delta(byId.get(c),byId.get(d)),c&&delta(rig.bones[c],rig.bones[d]));
    }
    for(const [id,value] of Object.entries(rawOffsets))if(id.startsWith('raw:')&&byId.has(id)){
      const rad=T.MathUtils.DEG2RAD;
      const rot=['x','y','z'].map(k=>T.MathUtils.clamp(Number(value?.[k])||0,-180,180)*rad);
      byId.get(id).quaternion.multiply(q.setFromEuler(new T.Euler(...rot)));
    }
  }
  function alignFloor(){
    if(!pelvisInv||sole.length<4)return;
    root.updateMatrixWorld(true);
    let low=Infinity;
    for(const [foot,point] of sole)low=Math.min(low,p.copy(point).applyMatrix4(foot.matrixWorld).y);
    if(Number.isFinite(low)){
      const e=pelvisInv.elements;
      pelvis.position.add(p.set(-e[4]*low,-e[5]*low,-e[6]*low));
    }
  }
  return {byId,rows,drive,alignFloor,handChannels:()=>hands};
}
