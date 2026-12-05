import {HAND_STARTS, nativeDepth, observedXY, sampleAspectRatio} from './h553-observations.js';
import {Vector3} from './vendor/three.core.min.js';
import {palmMotion} from './palm-motion.js';

// Same signed limits (radians) as the source reconstruction's dorsal frames.
const ROLL_LIMIT=[.52,.40,.34,.38,.47];
const finite3=p=>p?.length===3&&p.every(Number.isFinite);

export function capturedSurfaceCues(frame,side){
  if(!frame?.usable||frame.time_valid===false||frame.interpolated)return null;
  const index=side==='left'?0:1,start=HAND_STARTS[index];
  const hands=frame.avatar_derivative?.hands??frame.hand_motion;
  const hand=hands?.[index];
  if(!hand||hand.reassigned===true||hand.sourceSide&&hand.sourceSide!==side||
    (hand.reassigned!==false&&hand.sourceSide!==side)||hand.confidence<.2)return null;
  const xy=i=>observedXY(frame,i);
  const supported=i=>{
    const slot=start+i;
    const depth=finite3(frame.world?.hands?.[index]?.[i])||
      Number.isFinite(nativeDepth(frame,slot));
    return xy(slot)&&depth&&hand.inferred?.[i]===false&&finite3(hand.points?.[i])&&
      !(hand.pointConfidence&&!(hand.pointConfidence[i]>.19))&&
      !(frame.score_valid?.[slot]!==false&&Number.isFinite(frame.scores?.[slot])&&frame.scores[slot]<.2);
  };
  if(![0,5,9,17].every(supported))return null;
  const aspect=frame.width/frame.height*sampleAspectRatio(frame);
  const distance=(a,b)=>Math.hypot((a[0]-b[0])*aspect,a[1]-b[1]);
  const wrist=xy(start),width=distance(xy(start+5),xy(start+17));
  const own=xy(15+index),other=xy(16-index),otherHand=xy(index?511:532);
  if(!(width>1e-5)||otherHand&&distance(wrist,otherHand)<.35*width||
    own&&other&&distance(wrist,other)+.2*width<distance(wrist,own))return null;
  const roll=ROLL_LIMIT.map((limit,d)=>{
    const r=1+4*d,value=hand.roll?.[d];
    return Number.isFinite(value)&&[r,r+1,r+2,r+3].every(supported)
      ?Math.max(-limit,Math.min(limit,value)):null;
  });
  const opposition=[1,2,3,4].every(supported)&&Number.isFinite(hand.opposition)?Math.max(0,Math.min(1,hand.opposition)):null;
  const points=Array.from({length:21},(_,i)=>supported(i)?new Vector3().fromArray(hand.points[i]):null);
  const along=points[9].clone().sub(points[0]).normalize(),across=points[5].clone().sub(points[17]);
  const breadth=Number.isFinite(hand.width)&&hand.width>0?hand.width:across.length();
  across.addScaledVector(along,-across.dot(along)).normalize();
  const normal=across.clone().cross(along);
  if(breadth<1e-6 || normal.lengthSq()<.5)return roll.some(Number.isFinite)||opposition!==null?{roll,opposition}:null;
  normal.normalize();
  const palm=palmMotion(points,{along,across,normal,width:breadth},hand);
  const bend=[],pulp=[];
  for(let d=0;d<5;d++){
    const i=1+4*d,phalanx=points.slice(i,i+4);
    if(!phalanx.every(Boolean)){bend.push(0);pulp.push(0);continue;}
    const links=phalanx.slice(1).map((p,j)=>p.clone().sub(phalanx[j]));
    bend.push(Math.min(1,(links[0].angleTo(links[1])+links[1].angleTo(links[2]))/2.5));
    const contact=hand.pressure?.[d],direction=hand.padNormals?.[d];
    // Only a supported contact into the volar or distal pulp loads this mask.
    const toward=finite3(direction)?new Vector3().fromArray(direction).normalize():null;
    const facing=toward?Math.max(toward.dot(normal)*(index?1:-1),toward.dot(links[2].normalize()),0):0;
    pulp.push(Number.isFinite(contact)?Math.min(1,Math.max(0,contact))*facing:0);
  }
  return {roll,opposition,cup:palm.cup,extension:palm.extension,bend,pulp,
    forward:palm.forward,abduct:palm.abduct,spread:palm.spread};
}

// links carry the actual local axis to each target rig's authored endpoint.
export function applyCapturedRoll(links,cues,rotation){
  let turns=0;
  for(const [d,link] of links.entries()){
    const angle=cues?.roll[d];
    if(!link||!Number.isFinite(angle)||Math.abs(angle)<1e-5)continue;
    const sign=Math.sign(link.bone.matrixWorld.determinant());
    link.bone.quaternion.multiply(rotation.setFromAxisAngle(link.axis,sign*angle));
    turns++;
  }
  return turns;
}
