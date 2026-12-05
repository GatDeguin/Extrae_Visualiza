import {Quaternion,Vector3} from './vendor/three.core.min.js';
import {palmOrientation} from './lsa-capture.js';
import {facialControlsFromMotion} from './face-motion.js';

// Media time, independent of display refresh and the user's playback speed.
const HOLD_US=120000;
const WRIST_RAD_PER_US=1440*Math.PI/180/1e6;
const sideNames=['izquierda','derecha'];
const sideIds=['L','R'];

// The capture stores local rotations on pelvis → spine → chest. Once the
// pelvis is planted, preserve the chest's world orientation for both arms
// and the head. Share the turn across the lumbar and thoracic joints.
export function captureForPosture(capture,posture){
  if(!capture || posture!=='standing' || !capture.support[0])return capture;
  const rotations={...capture.rotations};
  const chestWorld=new Quaternion();
  for(const id of ['pelvis','spine','chest']){
    if(rotations[id])chestWorld.multiply(new Quaternion().fromArray(rotations[id]));
  }
  if(rotations.chest || rotations.pelvis || rotations.spine){
    const lumbar=new Quaternion();
    const halfAngle=lumbar.angleTo(chestWorld)/2;
    lumbar.rotateTowards(chestWorld,Math.min(halfAngle,17*Math.PI/180));
    rotations.spine=lumbar.toArray();
    rotations.chest=lumbar.invert().multiply(chestWorld).normalize().toArray();
  }
  delete rotations.pelvis;
  for(const side of sideIds){
    for(const id of ['thigh','shin','foot','toes'])delete rotations[id+'.'+side];
  }
  return {...capture,rotations};
}

function limitWrist(view,prior,side,step) {
  const key='hand.'+sideIds[side], before=prior.rotations[key], after=view.rotations[key];
  if(before && after){
    const from=new Quaternion().fromArray(before), to=new Quaternion().fromArray(after);
    if(from.angleTo(to)>step) view.rotations[key]=from.rotateTowards(to,step).toArray();
  }
  // In HD the rig follows measured vectors. A rigid rotation about the wrist
  // preserves the finger lengths, bends and missing landmarks of this sample.
  const points=view.hands[side], from=palmOrientation(prior.hands[side]), to=palmOrientation(points);
  if(!from || !to || from.angleTo(to)<=step)return;
  const delta=from.rotateTowards(to,step).multiply(to.invert());
  const wrist=new Vector3().fromArray(points[0]);
  view.hands[side]=points.map(p=>p?new Vector3().fromArray(p).sub(wrist).applyQuaternion(delta).add(wrist).toArray():null);
}

function holdHand(view,prior,side){
  view.hands[side]=prior.hands[side];
  view.support[2+side]=prior.support[2+side];
  for(const field of ['rotations','channels']){
    for(const [key,value] of Object.entries(prior[field])){
      if(key.endsWith('.'+sideIds[side]) && /^(hand|thumb|index|middle|ring|pinky)/.test(key))view[field][key]=value;
    }
  }
}

function displayCopy(c){
  return {...c,hands:c.hands.slice(),support:c.support.slice(),rotations:{...c.rotations},channels:{...c.channels}};
}

const localRotation=(rotations,key)=>rotations[key]?new Quaternion().fromArray(rotations[key]):new Quaternion();
const chestRotation=rotations=>localRotation(rotations,'pelvis')
  .multiply(localRotation(rotations,'spine')).multiply(localRotation(rotations,'chest'));

// When the hips leave the crop, the two shoulders still locate their transverse
// axis. Transport the last measured torso onto that axis. Only its unobserved
// twist is borrowed. The captured arm and head rotations use the original
// torso as their parent, so change their reference back to preserve the sign.
function torsoFromShoulders(capture,prior){
  const view=displayCopy(capture),r=view.rotations;
  const before=chestRotation(r),last=chestRotation(prior.rotations);
  const across=q=>new Vector3(1,0,0).applyQuaternion(q);
  const corrected=new Quaternion().setFromUnitVectors(across(last),across(before)).multiply(last);
  // A measured distal leg with no tracked thigh uses the rig's authored
  // thigh pose. Keep its parent intact rather than displace that observation.
  const distalLeg=sideIds.some(s=>!r['thigh.'+s] && (r['shin.'+s] || r['foot.'+s]));
  const hip=distalLeg?new Quaternion():localRotation(prior.rotations,'pelvis');
  if(!distalLeg)r.pelvis=hip.toArray();
  r.chest=hip.clone().multiply(localRotation(r,'spine')).invert().multiply(corrected).normalize().toArray();
  const rebase=corrected.invert().multiply(before);
  function reparent(id,delta){
    r[id]=delta.clone().multiply(localRotation(r,id)).normalize().toArray();
  }
  if(r.neck || r.head)reparent(r.neck?'neck':'head',rebase);
  for(const side of sideIds){
    // Leave the shoulders attached to the recovered chest; an observed upper
    // arm starts there but continues in its current world-space direction.
    if(r['upperArm.'+side])reparent('upperArm.'+side,rebase);
    else if(r['forearm.'+side] || r['hand.'+side])reparent('clavicle.'+side,rebase);
    if(r['thigh.'+side])reparent('thigh.'+side,hip.clone().invert());
  }
  return view;
}

export function createCapturePlayback(){
  let prev,streamId,lastObserved,lastFace,lastTorso,hands=[],result;
  const lastFaceChannels=new Map(),lastLids=new Map();
  function missingAtTime(history,observed,t){
    const missing={};
    for(const [key,prior] of history){
      if(t-prior.time>HOLD_US)history.delete(key);
      else if(!Object.hasOwn(observed,key))missing[key]=prior.value;
    }
    for(const [key,value] of Object.entries(observed))history.set(key,{value,time:t});
    return missing;
  }
  function reset(){prev=null;lastObserved=null;lastFace=null;lastTorso=null;hands=[];result=null;streamId=null;lastFaceChannels.clear();lastLids.clear();}
  function update(raw,playing,stream){
    if(!raw){reset();return {capture:null,notice:''};}
    const t=raw.timestamp_us;
    const timed=Number.isSafeInteger(t) && Number.isSafeInteger(raw.index);
    if(playing && timed && prev && streamId===stream && t===prev.timestamp_us && raw.index===prev.index && raw.segment_id===prev.segment_id){
      return result;
    }
    const continuous=!!(playing && timed && prev && streamId===stream && Number.isSafeInteger(prev.timestamp_us)
      && raw.index>prev.index && t>prev.timestamp_us && t-prev.timestamp_us<=HOLD_US);
    if(!continuous)reset();
    const sameSegment=continuous && prev.segment_id===raw.segment_id;
    if(!sameSegment){hands=[];lastFace=null;lastTorso=null;lastFaceChannels.clear();lastLids.clear();}
    const lids=raw.support[1]?raw.eyelidAperture??{}:{};
    for(const [key,suffix] of [['L','Left'],['R','Right']]){
      // Fresh detector evidence supersedes a previous contour on that eye.
      if(!Object.hasOwn(lids,key) && raw.support[1] &&
        ['eyeBlink','eyeSquint','eyeWide'].some(k=>Number.isFinite(raw.blendshapes?.[k+suffix])))lastLids.delete(key);
    }
    const heldLids=missingAtTime(lastLids,lids,t),hasHeldLids=Object.keys(heldLids).length>0;
    let capture=raw,notice='';
    if(raw.support.some(Boolean)){
      if(sameSegment){
        capture=displayCopy(raw);
        for(const [side,last] of hands.entries()){
          if(last && raw.support[side+2] && t-last.timestamp_us<=HOLD_US)
            limitWrist(capture,last,side,(t-last.timestamp_us)*WRIST_RAD_PER_US);
        }
      }
      lastObserved=capture;
      const held=[];
      if(raw.support[1]){
        // Keep the clock per coefficient. A visible mouth does not refresh the
        // last observation of an occluded eyelid. A newly observed zero wins.
        const observed=raw.faceMotion||{};
        if(Number.isFinite(raw.blendshapes?.browInnerUp)){
          // A measured common brow replaces older estimates of either side.
          lastFaceChannels.delete('browInnerUpLeft');
          lastFaceChannels.delete('browInnerUpRight');
        }
        const missing=missingAtTime(lastFaceChannels,observed,t),hasMissing=Object.keys(missing).length>0;
        if(hasMissing||hasHeldLids){
          capture=displayCopy(capture);
          if(hasMissing){
            capture.faceMotion={...missing,...observed};
            capture.face=facialControlsFromMotion(capture.faceMotion);
          }
          if(hasHeldLids)capture.eyelidAperture={...heldLids,...lids};
          held.push('regiones del rostro');
        }
        lastFace=raw;
      }
      else if(lastFace && t-lastFace.timestamp_us<=HOLD_US){
        capture=displayCopy(lastObserved);
        capture.face=lastFace.face;
        capture.blendshapes=lastFace.blendshapes;
        if(lastFace.faceMotion){
          capture.faceMotion=missingAtTime(lastFaceChannels,{},t);
          capture.face=facialControlsFromMotion(capture.faceMotion);
        }
        capture.support[1]=lastFace.support[1];
        if(hasHeldLids)capture.eyelidAperture=heldLids;
        // If pose landmarks still locate the head, use that current rotation.
        if(!capture.rotations.head && lastFace.rotations.head)capture.rotations.head=lastFace.rotations.head;
        held.push('rostro');
      }else lastFace=null;
      for(let side=0;side<2;side++){
        if(raw.support[side+2])hands[side]=lastObserved;
        else if(hands[side] && t-hands[side].timestamp_us<=HOLD_US){
          if(!held.length)capture=displayCopy(lastObserved);
          holdHand(capture,hands[side],side);
          held.push('mano '+sideNames[side]);
        }else hands[side]=null;
      }
      if(held.length)notice='Pose anterior de '+held.join(' y ')+' · sin observación';
    }else if(continuous && lastObserved && t-lastObserved.timestamp_us<=HOLD_US){
      capture=lastObserved;
      if(sameSegment && (lastFace?.faceMotion||hasHeldLids)){
        capture=displayCopy(lastObserved);
        if(lastFace?.faceMotion){
          capture.faceMotion=missingAtTime(lastFaceChannels,{},t);
          capture.face=facialControlsFromMotion(capture.faceMotion);
        }
        if(hasHeldLids)capture.eyelidAperture=heldLids;else delete capture.eyelidAperture;
        capture.support[1]=hasHeldLids||Object.keys(capture.faceMotion??{}).length?lastFace.support[1]:0;
      }
      notice='Sin observación · se mantiene el cuadro '+lastObserved.frame_index;
    }
    if(raw.rotations.pelvis && raw.rotations.chest)lastTorso=raw;
    else if(sameSegment && lastTorso && t-lastTorso.timestamp_us<=HOLD_US &&
      capture.rotations.chest && !capture.rotations.pelvis){
      capture=torsoFromShoulders(capture,lastTorso);
      notice=[notice,'Inclinación anterior del tronco · caderas sin observación'].filter(Boolean).join(' · ');
    }
    prev=raw;streamId=stream;
    result={capture,notice};
    return result;
  }
  return {update,reset};
}
