import {Vector3, Quaternion, Matrix4, MathUtils} from './vendor/three.core.min.js';
import * as Three from './vendor/three.core.min.js';
import {createAvatarRig, JOINTS} from './avatar-rig.js';

const digits = ['thumb','index','middle','ring','pinky'];
const jointIds = new Set(JOINTS.map(j => j.id));
const vector = a => new Vector3().fromArray(a);
const difference = (a,b) => a && b ? a.clone().sub(b) : null;
const midpoint = (a,b) => a && b ? a.clone().lerp(b,.5) : null;
const usableDirection = v => v && v.lengthSq() > 1e-12;
const unit = v => MathUtils.clamp(v,0,1);
const finite3 = a => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
const finiteXY = a => a && Number.isFinite(a[0]) && Number.isFinite(a[1]);
const worldRotation = b => b.getWorldQuaternion(new Quaternion());
const worldPoint = b => b.getWorldPosition(new Vector3());
const nativeZ=(frame,id)=>(!frame.native_valid || frame.native_valid[id]?.[2])
  ? frame.native_xyz?.[id]?.[2] ?? frame.z?.[id] : null;

// The image fixes the projected direction. Metric Z is scaled into image-height
// units using pairs in this region only. Each MediaPipe region has its own origin.
function region(frame,start,count,metric,pairs) {
  const aspect = frame.width / frame.height *
    (frame.sample_aspect_num > 0 && frame.sample_aspect_den > 0 ? frame.sample_aspect_num/frame.sample_aspect_den : 1);
  const roi = frame.roi;
  const depthScale = roi?.[2] > roi?.[0] ? aspect*(roi[2]-roi[0])/frame.width : aspect;
  const points = Array.from({length:count},(_,i) => {
    const id=start+i, p=frame.xy[id],mask=frame.native_valid?.[id];
    return frame.usable[id] && (!frame.native_valid || (mask?.[0] && mask?.[1])) && finiteXY(p)
      ? new Vector3((p[0]-.5)*aspect,.5-p[1],0) : null;
  });
  const ratios=[];
  for (const [a,b] of pairs) {
    if (!points[a] || !points[b] || !finite3(metric?.[a]) || !finite3(metric[b])) continue;
    const length=Math.hypot(metric[a][0]-metric[b][0],metric[a][1]-metric[b][1]);
    const spatial=Math.hypot(length,metric[a][2]-metric[b][2]);
    if (length>1e-5 && length>=.25*spatial) ratios.push(points[a].distanceTo(points[b])/length);
  }
  ratios.sort((a,b)=>a-b);
  const scale=ratios[Math.floor(ratios.length/2)];
  const z=i=>nativeZ(frame,start+i);
  // Establish a common zero for metric and native depth before filling holes.
  const origin=points.findIndex((p,i)=>p && finite3(metric?.[i]) && Number.isFinite(z(i)));
  const nativeOrigin=origin>=0?origin:points.findIndex((p,i)=>p && Number.isFinite(z(i)));
  const metricOrigin=origin>=0?origin:points.findIndex((p,i)=>p && finite3(metric?.[i]));
  points.forEach((p,i)=>{
    if (!p) return;
    if (scale>0 && finite3(metric?.[i])) p.z=(metric[metricOrigin][2]-metric[i][2])*scale;
    else if (Number.isFinite(z(i))) p.z=(z(nativeOrigin)-z(i))*depthScale;
  });
  return {points,metricScale:scale};
}

function basis(a,b) {
  if (!usableDirection(a) || !usableDirection(b)) return null;
  const x=a.clone().normalize(), z=x.clone().cross(b.clone().normalize());
  if (z.lengthSq()<.0001) return null;
  z.normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,z.clone().cross(x),z));
}

// Use the same two measured axes for the independent HD wrist and its playback limit.
export function palmOrientation(points) {
  if (![0,5,9,17].every(i=>points[i])) return null;
  return basis(vector(points[9]).sub(vector(points[0])),vector(points[5]).sub(vector(points[17])));
}

// Two corresponding axes retain twist (notably the palm); a single measured
// segment supplies swing only and keeps the authored axial rotation.
export function aim(bone,current,target,currentHint,targetHint) {
  if (!usableDirection(current) || !usableDirection(target)) return false;
  const src=basis(current,currentHint), dst=basis(target,targetHint);
  const delta=src && dst ? dst.multiply(src.invert()) :
    new Quaternion().setFromUnitVectors(current.clone().normalize(),target.clone().normalize());
  const world=delta.multiply(worldRotation(bone));
  bone.quaternion.copy(worldRotation(bone.parent).invert().multiply(world)).normalize();
  return true;
}

function directionBetween(bones,a,b) {
  return difference(worldPoint(bones[b]),worldPoint(bones[a]));
}

const projectedLength=v=>Math.hypot(v.x,v.y);

// A signed depth estimate selects the branch of a fixed-length link. Near
// the image plane it must pass continuously through zero as the signer turns.
function projectLink(target,length) {
  const radial=projectedLength(target);
  if(radial<1e-8)return target.clone().setLength(length);
  const depth=Math.sqrt(Math.max(0,length*length-radial*radial));
  const branch=MathUtils.clamp(target.z/(.12*length),-1,1);
  return new Vector3(target.x,target.y,depth*branch).setLength(length);
}

// Preserve the signing-space location and the direction in which the forearm
// points. If a signer has longer projected limbs than the avatar, reaching
// the wrist at all costs would move or reverse the elbow in the image.
function registeredArm(upper,lower,elbow,wrist) {
  const first=projectLink(elbow,upper.length());
  const second=wrist.clone().sub(first);
  const measured=wrist.clone().sub(elbow);
  const along=measured.clone().setZ(0);
  if(usableDirection(along)){
    along.normalize();
    const across=new Vector3(-along.y,along.x,0);
    const parallel=Math.max(0,second.dot(along));
    const limit=parallel*Math.tan(MathUtils.degToRad(1.5));
    const offset=MathUtils.clamp(second.dot(across),-limit,limit);
    second.copy(along).multiplyScalar(parallel).addScaledVector(across,offset);
  }
  second.z=measured.z;
  const fore=projectLink(second,lower.length());
  // A common turn in the image preserves elbow flexion. Minimize the two
  // landmark residuals together, giving the wrist priority in signing space.
  const tip=first.clone().add(fore);
  const cosine=first.x*elbow.x+first.y*elbow.y+3*(tip.x*wrist.x+tip.y*wrist.y);
  const sine=first.x*elbow.y-first.y*elbow.x+3*(tip.x*wrist.y-tip.y*wrist.x);
  const turn=MathUtils.clamp(Math.atan2(sine,cosine),-Math.PI/24,Math.PI/24);
  const normal=new Vector3(0,0,1);
  return [first.applyAxisAngle(normal,turn),fore.applyAxisAngle(normal,turn)];
}

// Each metacarpal starts inside the palm, away from the tracked wrist. Turn
// about the registered normal to match the observed knuckle spread while
// retaining the calibrated middle axis, palm normal and finger lengths.
function knuckleSpread(bones,s,h,move) {
  if(![0,5,9,17].every(i=>h[i]))return;
  const along=difference(h[9],h[0]),normal=along.clone().cross(difference(h[5],h[17]));
  if(!usableDirection(normal))return;
  normal.normalize();
  const id=n=>n+'.'+s,wrist=worldPoint(bones[id('hand')]);
  const scale=worldPoint(bones[id('middle1')]).distanceTo(wrist)/along.length();
  for(const [name,j] of [['index',5],['ring',13],['pinky',17]]){
    if(!h[j])continue;
    const meta=id(name+'Meta'),base=worldPoint(bones[meta]);
    const observed=difference(h[j],h[0]).multiplyScalar(scale).add(wrist).sub(base);
    const current=difference(worldPoint(bones[id(name+'1')]),base);
    const from=current.clone().projectOnPlane(normal),to=observed.projectOnPlane(normal);
    if(!usableDirection(from)||!usableDirection(to))continue;
    const angle=Math.atan2(normal.dot(from.clone().cross(to)),from.dot(to));
    const target=current.clone().applyAxisAngle(normal,MathUtils.clamp(angle,-Math.PI/10,Math.PI/10));
    move(meta,current,target,normal,normal);
  }
}

function faceFromPoints(f,blend) {
  const dist=(a,b)=>f[a]&&f[b]?f[a].distanceTo(f[b]):null;
  const ratio=(a,b,c,d)=>{const x=dist(a,b),y=dist(c,d);return x!==null&&y>1e-6?x/y:null;};
  const mean=arr=>{const values=arr.filter(Number.isFinite);return values.length?values.reduce((a,b)=>a+b)/values.length:null;};
  const value=(names,fallback)=>mean(names.map(n=>Number.isFinite(blend?.[n])?blend[n]:null)) ?? fallback ?? 0;
  const eyes=mean([ratio(159,145,33,133),ratio(386,374,263,362)]);
  const lips=ratio(13,14,61,291), brows=mean([ratio(105,159,33,133),ratio(334,386,263,362)]);
  const smile=ratio(61,291,234,454);
  const gaze=(inner,outer,iris,upper,lower)=>{
    if (![inner,outer,iris,upper,lower].every(i=>f[i])) return null;
    const across=difference(f[outer],f[inner]);
    if(across.x<0)across.negate();
    const vertical=difference(f[upper],f[lower]);
    if (!usableDirection(across)||!usableDirection(vertical)) return null;
    return [difference(f[iris],midpoint(f[inner],f[outer])).dot(across)/across.lengthSq()*3,
      difference(f[iris],midpoint(f[upper],f[lower])).dot(vertical)/vertical.lengthSq()*2];
  };
  const looks=[gaze(133,33,468,159,145),gaze(362,263,473,386,374)].filter(Boolean);
  const signed=(positive,negative,fallback)=>MathUtils.clamp(
    (positive.concat(negative).some(n=>Number.isFinite(blend?.[n])) ?
      value(positive,0)-value(negative,0) : fallback) || 0,-1,1);
  return {
    blink:unit(value(['eyeBlinkLeft','eyeBlinkRight'],eyes===null?0:(.27-eyes)/.22)),
    jaw:unit(value(['jawOpen'],lips===null?0:(lips-.025)*2.8)),
    brow:unit(value(['browInnerUp','browOuterUpLeft','browOuterUpRight'],brows===null?0:(brows-.3)*2.4)),
    smile:unit(value(['mouthSmileLeft','mouthSmileRight'],smile===null?0:(smile-.32)*5)),
    lookX:signed(['eyeLookOutLeft','eyeLookInRight'],['eyeLookInLeft','eyeLookOutRight'],mean(looks.map(x=>x[0]))),
    lookY:signed(['eyeLookUpLeft','eyeLookUpRight'],['eyeLookDownLeft','eyeLookDownRight'],mean(looks.map(x=>x[1]))),
  };
}

let reference;
export function capturePose(frame,source='',caption='') {
  if (!frame || frame.xy?.length!==553 || frame.usable?.length!==553 ||
      !(frame.width>0 && frame.height>0 && Number.isFinite(frame.width/frame.height))) return null;
  const body=region(frame,0,33,frame.world?.pose,[[11,12],[11,13],[12,14],[23,24]]);
  const pose=body.points,face=region(frame,33,478,null,[]).points;
  const hands=[511,532].map((s,i)=>region(frame,s,21,frame.world?.hands?.[i],[[0,5],[0,9],[0,17],[5,17]]).points);
  const rig=reference??=createAvatarRig(Three);
  rig.apply({pose:'neutral',autoBlink:false});
  const {bones}=rig, rotations={}, channels={};
  function move(id,current,target,hint,desiredHint) {
    if (aim(bones[id],current,target,hint,desiredHint)) rotations[id]=bones[id].quaternion.toArray();
  }
  const between=(a,b)=>directionBetween(bones,a,b);
  const shoulders=midpoint(pose[11],pose[12]),hips=midpoint(pose[23],pose[24]);
  const up=new Vector3(0,1,0),torsoUp=difference(shoulders,hips);
  const hipWidth=difference(pose[23],pose[24]), shoulderWidth=difference(pose[11],pose[12]);
  if (hipWidth) move('pelvis',between('thigh.R','thigh.L'),hipWidth,up,torsoUp??up);
  if (shoulderWidth) move('chest',between('upperArm.R','upperArm.L'),shoulderWidth,
    between('pelvis','neck'),torsoUp??up);
  const actorShoulders=between('upperArm.R','upperArm.L');
  const scale=shoulderWidth && projectedLength(shoulderWidth)>1e-5
    ? projectedLength(actorShoulders)/projectedLength(shoulderWidth) : null;
  const faceEyeL=midpoint(face[263],face[362]),faceEyeR=midpoint(face[33],face[133]);
  const [eyeL,eyeR]=faceEyeL&&faceEyeR ? [faceEyeL,faceEyeR] : [pose[2],pose[5]];
  // MediaPipe pose uses 2 = left eye and 5 = right eye.
  const bodyEyes=midpoint(pose[2],pose[5]);
  const faceUp=difference(face[10],face[152])??difference(bodyEyes,midpoint(pose[9],pose[10]));
  move('head',between('eye.R','eye.L'),difference(eyeL,eyeR),
    up.clone().applyQuaternion(worldRotation(bones.head)),faceUp);
  if(rotations.head && scale && body.metricScale>0 && bodyEyes && finite3(frame.world?.pose?.[2]) && finite3(frame.world.pose[5])){
    const eyes=midpoint(eyeL,eyeR);
    const shoulderCenter=midpoint(worldPoint(bones['upperArm.L']),worldPoint(bones['upperArm.R']));
    const eyeCenter=midpoint(worldPoint(bones['eye.L']),worldPoint(bones['eye.R']));
    const measured=eyes.clone().sub(shoulders).multiplyScalar(scale).add(shoulderCenter);
    measured.z=(bodyEyes.z-shoulders.z)*scale+shoulderCenter.z;
    // Move the head through the neck before restoring the captured gaze axis.
    // Rotating the eyeballs themselves would corrupt the facial expression.
    const head=worldPoint(bones.head),neck=worldPoint(bones.neck);
    const length=between('neck','head'),goal=measured.sub(eyeCenter).add(head).sub(neck);
    const next=projectLink(goal,length.length());
    if(usableDirection(next) && usableDirection(length)){
      const original=worldRotation(bones.head);
      const swing=new Quaternion().setFromUnitVectors(length.clone().normalize(),next.normalize());
      const limited=new Quaternion().rotateTowards(swing,MathUtils.degToRad(32));
      move('neck',length,length.clone().applyQuaternion(limited));
      bones.head.quaternion.copy(worldRotation(bones.head.parent).invert().multiply(original)).normalize();
      rotations.head=bones.head.quaternion.toArray();
    }
  }
  for (const [i,s] of ['L','R'].entries()) {
    const h=hands[i];
    const id=n=>n+'.'+s,shoulder=pose[11+i],elbow=pose[13+i];
    const distal=pose[15+i]??pose[17+i]??pose[19+i]??pose[21+i];
    const wrist=pose[15+i]?.clone()??(h[0] && distal ? distal.clone() : null);
    // Body and hand detectors have different Z origins. Take image XY from
    // the hand wrist where observed and keep body depth for arm positioning.
    if(wrist && h[0]){wrist.x=h[0].x;wrist.y=h[0].y;}
    let arm=difference(elbow,shoulder),fore=difference(wrist,elbow);
    const upper=between(id('upperArm'),id('forearm')),lower=between(id('forearm'),id('hand'));
    const calibrated=scale && body.metricScale>0 && [11,12,13+i].every(n=>finite3(frame.world?.pose?.[n]));
    const landmarks=[11+i,13+i,15+i];
    const depth=body.metricScale>0 && landmarks.every(n=>finite3(frame.world?.pose?.[n])) ||
      landmarks.every(n=>Number.isFinite(nativeZ(frame,n)));
    if(pose[15+i] && usableDirection(arm) && usableDirection(fore) && depth){
      // Native morphs use flexion relative to the authored bent bind pose.
      // Measure the observed chain before adapting its lengths to the avatar.
      const bind=n=>vector(rig.rest.get(id(n)).position);
      const bindUpper=bind('forearm').sub(bind('upperArm')),bindFore=bind('hand').sub(bind('forearm'));
      channels[id('forearm')]={flex:MathUtils.radToDeg(arm.angleTo(fore)-bindUpper.angleTo(bindFore))};
    }
    if(calibrated && arm){
      const measuredElbow=arm.clone().multiplyScalar(scale);
      if(wrist && finite3(frame.world.pose[15+i])){
        [arm,fore]=registeredArm(upper,lower,measuredElbow,difference(wrist,shoulder).multiplyScalar(scale));
      }else{
        arm=projectLink(measuredElbow,upper.length());
      }
    }
    move(id('upperArm'),upper,arm,lower,fore);
    move(id('forearm'),between(id('forearm'),id('hand')),fore);
    move(id('hand'),between(id('hand'),id('middle1')),difference(h[9],h[0]),
      between(id('pinky1'),id('index1')),difference(h[5],h[17]));
    knuckleSpread(bones,s,h,move);
    for (const [digit,d] of digits.entries()) for (let j=0;j<3;j++) {
      const index=1+4*digit+j, boneId=id(d+(j+1)), link=difference(h[index+1],h[index]);
      const rest=rig.rest.get(boneId);
      const current=difference(vector(rest.end),vector(rest.position)).applyQuaternion(worldRotation(bones[boneId]));
      move(boneId,current,link);
      const prev=difference(h[index],h[j===0?0:index-1]);
      if (usableDirection(link)&&usableDirection(prev)) channels[boneId]={flex:MathUtils.radToDeg(prev.angleTo(link))};
    }
    const thigh=difference(pose[25+i],pose[23+i]),shin=difference(pose[27+i],pose[25+i]);
    move(id('thigh'),between(id('thigh'),id('shin')),thigh,between(id('shin'),id('foot')),shin);
    move(id('shin'),between(id('shin'),id('foot')),shin);
    move(id('foot'),between(id('foot'),id('toes')),difference(pose[31+i],pose[29+i]));
  }
  const relative=hands.map(h=>{
    const origin=h[0]??h.find(Boolean);
    return h.map(p=>p?p.clone().sub(origin).toArray():null);
  });
  const support=[pose,face,...hands].map(points=>points.filter(Boolean).length);
  const blendshapes=Object.fromEntries(Object.entries(support[1]?frame.face_expression??{}:{})
    .filter(([k,v])=>/^(brow|cheek|eye|jaw|mouth|nose|tongue)[A-Za-z]{1,35}$/.test(k)&&Number.isFinite(v))
    .map(([k,v])=>[k,unit(v)]));
  return {
    source:String(source),caption:String(caption),index:frame.index??frame.frame_index??null,
    frame_index:frame.frame_index??frame.index??null,time_valid:frame.time_valid!==false,
    timestamp_us:frame.timestamp_us??null,segment_id:frame.segment_id??null,
    support,rotations,channels,hands:relative,face:support[1]?faceFromPoints(face,blendshapes):{},blendshapes,
  };
}

// The HD hand uses independent local bone axes and authored bind quaternions.
// Align its own wrist and each real phalanx, using the same observed link vectors.
export function driveDetailHand(rig,side,points) {
  if (!points) return;
  const h=points.map(p=>p?vector(p):null);
  const bone=(d,j)=>rig.bones.get((d==='thumb'?'thumb':d+'-finger')+'-'+
    (d==='thumb'?['metacarpal','phalanx-proximal','phalanx-distal','tip']:['phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'])[j]);
  const wrist=rig.bones.get('wrist');
  if(!wrist)return;
  aim(wrist,difference(worldPoint(bone('middle',0)),worldPoint(wrist)),difference(h[9],h[0]),
    difference(worldPoint(bone('index',0)),worldPoint(bone('pinky',0))),difference(h[5],h[17]));
  for (const [digit,d] of digits.entries()) for(let j=0;j<3;j++){
    const b=bone(d,j),end=bone(d,j+1),index=1+4*digit+j;
    if(b&&end)aim(b,difference(worldPoint(end),worldPoint(b)),difference(h[index+1],h[index]));
  }
}

export function validCapture(c) {
  const counts=[33,478,21,21];
  return c && typeof c.source==='string' && typeof c.caption==='string' &&
    [c.index,c.frame_index,c.timestamp_us].every(n=>n===null||Number.isSafeInteger(n)) && typeof c.time_valid==='boolean' &&
    (c.segment_id===null||typeof c.segment_id==='string'||Number.isSafeInteger(c.segment_id)) &&
    Array.isArray(c.support)&&c.support.length===4&&c.support.every((n,i)=>Number.isInteger(n)&&n>=0&&n<=counts[i]) &&
    c.rotations && Object.entries(c.rotations).every(([id,q])=>jointIds.has(id)&&Array.isArray(q)&&q.length===4&&
      q.every(Number.isFinite)&&Math.abs(Math.hypot(...q)-1)<.0001) &&
    c.channels && Object.entries(c.channels).every(([id,row])=>jointIds.has(id)&&Number.isFinite(row?.flex)&&Math.abs(row.flex)<=180) &&
    Array.isArray(c.hands)&&c.hands.length===2&&c.hands.every(h=>Array.isArray(h)&&h.length===21&&h.every(p=>p===null||finite3(p))) &&
    c.face && Object.entries(c.face).every(([k,v])=>['blink','brow','smile','jaw','lookX','lookY'].includes(k)&&Number.isFinite(v)&&Math.abs(v)<=1) &&
    c.blendshapes && Object.entries(c.blendshapes).every(([k,v])=>/^(brow|cheek|eye|jaw|mouth|nose|tongue)[A-Za-z]{1,35}$/.test(k)&&Number.isFinite(v)&&v>=0&&v<=1);
}
