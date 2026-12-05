// Same signed limits (radians) as the source reconstruction's dorsal frames.
const ROLL_LIMIT=[.52,.40,.34,.38,.47];
const finite3=p=>p?.length===3&&p.every(Number.isFinite);

export function capturedSurfaceCues(frame,side){
  if(!frame||frame.time_valid===false||frame.interpolated)return null;
  const index=side==='left'?0:1,start=511+index*21;
  const hands=frame.avatar_derivative?.hands??frame.hand_motion;
  const hand=hands?.[index];
  if(!hand||hand.reassigned===true||hand.sourceSide&&hand.sourceSide!==side||
    (hand.reassigned!==false&&hand.sourceSide!==side)||hand.confidence<.2)return null;
  const xy=i=>{
    const p=frame.xy?.[i],m=frame.native_valid;
    return frame.usable?.[i]&&(!m||m[i]?.[0]&&m[i]?.[1])&&
      Number.isFinite(p?.[0])&&Number.isFinite(p?.[1])?p:null;
  };
  const supported=i=>{
    const slot=start+i;
    const depth=finite3(frame.world?.hands?.[index]?.[i])||
      ((!frame.native_valid||frame.native_valid[slot]?.[2])&&Number.isFinite(frame.native_xyz?.[slot]?.[2]??frame.z?.[slot]));
    return xy(slot)&&depth&&hand.inferred?.[i]===false&&finite3(hand.points?.[i])&&
      !(hand.pointConfidence&&!(hand.pointConfidence[i]>.19))&&
      !(frame.score_valid?.[slot]!==false&&Number.isFinite(frame.scores?.[slot])&&frame.scores[slot]<.2);
  };
  if(![0,5,9,17].every(supported))return null;
  const aspect=frame.width/frame.height*(frame.sample_aspect_num>0&&frame.sample_aspect_den>0?frame.sample_aspect_num/frame.sample_aspect_den:1);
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
  return roll.some(Number.isFinite)||opposition!==null?{roll,opposition}:null;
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
