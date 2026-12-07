import * as THREE from './vendor/three/three.module.min.js';
import {palmAxes, wristNormals} from './hand-kinematics.js';
import {updateSmoothNormals} from './avatar-materials.js';
import {HAND_STARTS as HAND_OFFSETS} from './manus-estudio/h553-observations.js';

const {MathUtils, Quaternion, Vector3}=THREE;

const {clamp, lerp, smoothstep} = MathUtils;
const bell = (value, center, spread) => Math.exp(-(((value-center)/spread)**2));
const up = new Vector3(0, 1, 0);
const validSize = value => Number.isFinite(value) && value > .00001;

export function bodyFrame(across, vertical) {
  const x = across.clone().normalize(), z = x.clone().cross(vertical).normalize();
  return z.lengthSq() > .5 ? {x, y:z.clone().cross(x).normalize(), z} : null;
}

export const SHOULDER_FIT = Object.freeze({
  socketLevel:.10, medialInset:.066, verticalFromMarker:-.022, elevationGain:.024,
  sagittalFromMarker:-.009, reachGain:.014, heightResidual:.063,
  acromionLateral:.020, acromionVertical:.066, acromionSagittal:-.020,
  sternalLateral:.044, sternalVertical:.006, sternalSagittal:.112,
});

export function thoraxFrame(left, right, pelvis) {
  if (!left || !right) return null;
  const vertical = pelvis && left.clone().lerp(right,.5).sub(pelvis);
  const upAxis = vertical && validSize(vertical.length()) ? vertical.normalize() : AXIS_Y;
  const across = left.clone().sub(right).projectOnPlane(upAxis);
  return validSize(across.length()) ? bodyFrame(across,upAxis) : null;
}

function shoulderSocket(marker, center, frame, span, side, girdle) {
  const sign = side === 0 ? 1 : -1;
  const relative = marker.clone().sub(center).dot(frame.y)/span;
  const height = clamp(relative,-SHOULDER_FIT.heightResidual,SHOULDER_FIT.heightResidual);
  return marker.clone().addScaledVector(frame.x,-sign*span*SHOULDER_FIT.medialInset)
    .addScaledVector(frame.y,span*(height-relative+SHOULDER_FIT.verticalFromMarker+SHOULDER_FIT.elevationGain*girdle.lift))
    .addScaledVector(frame.z,span*(SHOULDER_FIT.sagittalFromMarker+SHOULDER_FIT.reachGain*girdle.reach));
}

// Learn dimensions only through dimensionless ratios. This also works in pose-local units.
export function bodyProportions(profile, span, observedHip) {
  const ratio = (v, fallback, lo, hi) => validSize(profile?.shoulderSpan) && validSize(v)
    ? clamp(v/profile.shoulderSpan, lo, hi) : fallback;
  return {
    hip: span * ratio(profile?.hipSpan, observedHip ? clamp(observedHip/span,.44,.98) : .74,.44,.98),
    trunk: span * ratio(profile?.torsoLength,.92,.66,1.75),
    armGirth: [0,1].map(i => Math.sqrt(ratio(profile?.upperArm?.[i],.73,.48,1.02)/.73)),
    forearmGirth: [0,1].map(i => Math.sqrt(ratio(profile?.forearm?.[i],.62,.44,.91)/.62)),
  };
}

// Sternoclavicular rotation, protraction, and scapular glide are inferred from
// the observed humerus. All offsets are evaluated on the surface, never written to pose points.
export function shoulderGirdle(shoulder, elbow, chest, side) {
  if (!shoulder || !elbow) return {lift:0, reach:0, cross:0};
  const upper = elbow.clone().sub(shoulder).normalize(), sign = side === 0 ? 1 : -1;
  return {lift: smoothstep(upper.dot(chest.y), -.85, .80),
    reach: smoothstep(upper.dot(chest.z), -.12, .86),
    cross: smoothstep(-sign * upper.dot(chest.x), .10, .78)};
}

export function spineSection(level, shoulder, collar, waist, chest, pelvis, span, hips, girdles) {
  const t = clamp((level-.15)/.85,0,1), rotation = smoothstep(t,.15,.92);
  const frame = bodyFrame(chest.x.clone().lerp(pelvis.x,rotation),
    chest.y.clone().lerp(pelvis.y,rotation)) || chest;
  const center = level < .15 ? collar.clone().lerp(shoulder,level/.15) : shoulder.clone().lerp(waist,t);
  center.addScaledVector(frame.z,span * (.018*bell(t,.68,.19) - .025*bell(t,.31,.24)) * Math.sin(Math.PI*t));
  const across = frame.x.clone().multiplyScalar(lerp(1,clamp(hips/(span*.74),.76,1.24),rotation));
  const section = {center, across, axis:frame.z};
  const shoulderFade=1-smoothstep(level,.52,.70);
  if (shoulderFade===0) return section;
  const ribs=smoothstep(level,.19,.33)*(1-smoothstep(level,.58,.70));
  const capLevel=bell(level,.19,.14), bladeLevel=bell(level,.32,.17);
  const pecLevel=bell(level,.38,.16), flankLevel=bell(level,.51,.18);
  const shoulderCrown=smoothstep(level,.0667,.145)*(1-smoothstep(level,.23,.42));
  const delta = new Vector3();
  section.warp = (x,z) => {
    const g = girdles[Number(x<0)], side = Math.sign(x);
    const width=Math.abs(x);
    const lateral=smoothstep(width,.10,.44), back=smoothstep(-z,.012,.15), front=smoothstep(z,.022,.16);
    const shoulderCap=shoulderFade*lateral*capLevel, blade=shoulderFade*back*bell(width,.29,.17)*bladeLevel;
    const pectoral=ribs*front*bell(width,.24,.17)*pecLevel;
    const flank=ribs*(.4+.6*back)*bell(width,.37,.12)*flankLevel;
    const crown=shoulderCrown*lateral*clamp(.032+.013*g.lift+.48*(g.height || 0),0,.045);
    return delta.copy(frame.y).multiplyScalar(span*(crown+.039*g.lift*shoulderCap+.025*g.lift*blade
        +.017*g.lift*pectoral+.012*g.lift*flank))
      .addScaledVector(frame.z,span*(.042*g.reach*shoulderCap-.026*g.lift*blade
        +(.010*g.reach+.011*g.cross)*pectoral-.008*g.reach*flank))
      .addScaledVector(frame.x,span*side*((.022*g.reach+.014*g.lift)*blade-.019*g.cross*shoulderCap
        -.012*g.cross*pectoral+.009*g.lift*flank));
  };
  return section;
}

export function cervicalCurve(root, skull, chest, head, span, restRatio, attachment) {
  if (!root || !skull || !chest || !validSize(span)) return null;
  const chord = skull.clone().sub(root), observed = chord.length();
  if (!validSize(observed)) return null;
  const direction = chord.divideScalar(observed);
  const neutral = validSize(restRatio) ? restRatio : clamp(observed/span,.13,.60);
  const length = span*(neutral + .065*Math.tanh((observed/span-neutral)/.065));
  const end = root.clone().addScaledVector(direction,length);
  const startTangent = chest.y.clone().lerp(direction,.50).normalize();
  const endTangent = (head?.y || direction).clone().lerp(direction,.34).normalize();
  const c1 = root.clone().addScaledVector(startTangent,length*.34).addScaledVector(chest.z,-length*.10);
  const c2 = end.clone().addScaledVector(endTangent,-length*.34).addScaledVector(chest.z,length*.085);
  const twist = head ? Math.atan2(head.z.dot(chest.x),head.z.dot(chest.z)) : 0;
  const correction=attachment?.clone().sub(end);
  const oldSlope=correction && head ? end.clone().sub(c2).multiplyScalar(3) : null;
  const slope=oldSlope && head.y.clone().multiplyScalar(oldSlope.length()).sub(oldSlope);
  return {neutral, at(t) {
    const u=1-t;
    const center = root.clone().multiplyScalar(u**3).addScaledVector(c1,3*u*u*t)
      .addScaledVector(c2,3*u*t*t).addScaledVector(end,t**3);
    const tangent = c1.clone().sub(root).multiplyScalar(u*u)
      .addScaledVector(c2.clone().sub(c1),2*u*t).addScaledVector(end.clone().sub(c2),t*t);
    if (correction && t>.25) {
      // Keep the lower throat fitted to the shirt and blend into the socket in the head.
      const q=(t-.25)/.75;
      center.addScaledVector(correction,q*q*(3-2*q));
      tangent.addScaledVector(correction,2*q*(1-q)/.75);
      if (slope) {
        center.addScaledVector(slope,.75*q*q*(q-1));
        tangent.addScaledVector(slope,q*(3*q-2)/3);
      }
    }
    tangent.normalize();
    const skullBlend=correction ? smoothstep(t,.80,1) : 0;
    const hint=chest.x.clone().applyAxisAngle(chest.y,twist*(.16*t+.84*t*t));
    if (skullBlend && head) hint.lerp(head.x,skullBlend);
    const basis=bodyFrame(hint,tangent) || chest, delta=new Vector3();
    const across=skullBlend ? basis.x.clone().multiplyScalar(1-.06*skullBlend) : basis.x;
    const axis=skullBlend ? basis.z.clone().multiplyScalar(1-.05*skullBlend) : basis.z;
    return {center,tangent,across,axis,warp(x,z) {
      const side = Math.sign(x), front = smoothstep(z,-.025,.055);
      const scm = bell(Math.abs(x), lerp(.045,.100,t), .029) * Math.sin(Math.PI*t) * front;
      const tension = .006+.014*Math.max(0,-side*Math.sin(twist));
      const jaw = correction ? -.006*bell(t,.80,.12)*front : .016*smoothstep(t,.64,1)*front;
      const trap = (1-front)*(1-t)**2;
      return delta.copy(basis.z).multiplyScalar(span*(scm*tension+jaw-.012*trap))
        .addScaledVector(basis.x,span*side*(.004*scm+.018*trap));
    }};
  }};
}

export function carpalDirection(forearm, palm) {
  if (!palm?.along) return forearm.clone();
  // Undo the bend before measuring deviation. Projecting the radial axis
  // directly onto the forearm collapses it in a sharply deviated wrist.
  const unbend=new Quaternion().setFromUnitVectors(palm.along,forearm);
  const radial=palm.across.clone().applyQuaternion(unbend);
  radial.addScaledVector(forearm,-radial.dot(forearm)).normalize();
  if (radial.lengthSq()<.5) return forearm.clone();
  const dorsal=forearm.clone().cross(radial).normalize(), ahead = Math.max(.04,palm.along.dot(forearm));
  const flex=Math.atan2(palm.along.dot(dorsal),ahead), deviation=Math.atan2(palm.along.dot(radial),ahead);
  // Radiocarpal contribution to bending and lateral deviation. The palm collar
  // takes the remaining mediocarpal rotation towards the observed metacarpals.
  return forearm.clone().addScaledVector(dorsal,Math.tan(.64*Math.tanh(.58*flex/.64)))
    .addScaledVector(radial,Math.tan(.32*Math.tanh(.38*deviation/.32))).normalize();
}

// Hermite end tangents in forearm-length units. Both the section orientation
// and its actual centreline approach the same tangent at the palm seam.
export function wristSection(pose, level, from, to, reach, start) {
  const u=clamp((level-start)/(2-start),0,1), turn=to.clone().sub(from);
  const center=pose.center.clone().addScaledVector(turn,reach*u**3*(-4+u*(7-3*u)));
  const tangent=from.clone().addScaledVector(turn,u*u*(-12+u*(28-15*u))).normalize();
  const rotation=new Quaternion().setFromUnitVectors(pose.tangent,tangent);
  return {center,tangent,across:pose.across.clone().applyQuaternion(rotation),
    axis:pose.axis.clone().applyQuaternion(rotation)};
}

export function handClosure(points, offset) {
  let total=0, count=0;
  for (const base of [5,9,13,17]) {
    const [a,b,c]=[0,1,2].map(i=>points[offset+base+i]);
    if (!a || !b || !c) continue;
    const u=b.clone().sub(a), v=c.clone().sub(b);
    if (u.lengthSq()<1e-10 || v.lengthSq()<1e-10) continue;
    total += smoothstep(1-u.normalize().dot(v.normalize()),.03,1.25); count++;
  }
  return count ? total/count : 0;
}

export function elbowKinematics(memory, joints, chest, side, clock, segment) {
  if (!chest || !joints.every(Boolean)) return null;
  const upper=joints[1].clone().sub(joints[0]).normalize(), lower=joints[2].clone().sub(joints[1]).normalize();
  if (upper.lengthSq()<.5 || lower.lengthSq()<.5) return null;
  const dot=clamp(upper.dot(lower),-1,1), angle=Math.acos(dot);
  const hinge=upper.clone().cross(lower), outward=chest.x.clone().multiplyScalar(side ? -1 : 1);
  const sequential=memory.segment===segment && Number.isFinite(clock) && clock>=memory.time && clock-memory.time<220000;
  if (!sequential) {memory.axis=null;memory.carry=0;}
  if (angle>.28 && angle<2.84) {
    hinge.normalize();
    if (!memory.axis || memory.axis.dot(hinge)<.35) memory.axis=hinge;
    else if (memory.time!==clock) memory.axis.lerp(hinge,.40).normalize();
  }
  const axis=memory.axis?.clone() || outward;
  axis.addScaledVector(upper,-axis.dot(upper)).normalize();
  if (axis.lengthSq()<.5) return null;
  if (angle<.30 && (!sequential || clock!==memory.time)) {
    const measured=clamp(Math.atan2(lower.dot(axis),Math.max(.25,dot)),-.28,.28);
    memory.carry=lerp(memory.carry,measured,sequential ? .24 : 1);
  }
  memory.segment=segment;memory.time=clock;
  return {axis,front:axis.clone().cross(upper).normalize(),carry:memory.carry};
}

export function armSection(pose, t, joints, span, twist, controls, sleeve) {
  if (!pose) return null;
  const {center, across, axis} = pose;
  const g=controls.girdle || {lift:0,reach:0,cross:0}, sign=controls.side===1?-1:1;
  const a=joints[0], b=joints[1], c=joints[2];
  const upper=a && b && b.clone().sub(a).normalize(), lower=b && c && c.clone().sub(b).normalize();
  const flex=upper && lower ? .5*(1-clamp(upper.dot(lower),-1,1)) : 0;
  const distal=smoothstep(t,1.03,1.96), grip=controls.grip || 0;
  const girth = lerp(controls.armGirth || 1, controls.forearmGirth || 1, smoothstep(t,.83,1.22));
  const size=1+(girth-1)*(sleeve?1.05:1)*(.65-.65*smoothstep(t,1.71,2));
  const section={...pose,across:across.clone().multiplyScalar(size),axis:axis.clone().multiplyScalar(size)};
  const front = controls.elbow?.front || (lower && upper ? lower.clone().addScaledVector(upper,-lower.dot(upper)) : null);
  const bendX = front?.lengthSq()>.008 ? front.normalize().dot(across) : 0;
  const bendZ = front?.lengthSq()>.008 ? front.dot(axis) : 1;
  const belly = bell(t,.62,.22)*flex, joint=bell(t,.998,.095);
  const proximal=bell(t,1.30,.22), tendons=bell(t,1.72,.16), cuffFade=1-smoothstep(t,1.90,2);
  const shoulder=bell(t,.20,.18), axilla=bell(t,.38,.16);
  const delta=new Vector3(), turn=twist*distal;
  // The ulna retains its proximal orientation. The radial ridge rotates toward
  // the thumb with the distal radius. Positions are in the twisted section frame.
  const radialX=controls.radialSign ?? sign, ulnarX=-radialX*Math.cos(turn), ulnarZ=radialX*Math.sin(turn);
  const q=(2-t)/.065, waist=q*Math.exp(1-q), rimFade=1-smoothstep(t,1.945,2);
  const radialStyloid=.0045*bell(t,1.924,.058)*rimFade-.010*waist;
  const ulnarStyloid=.0055*bell(t,1.869,.065)*rimFade-.002*waist;
  if (sleeve && controls.quality<.64) return section;
  section.warp=(x,z)=>{
    const radius=Math.hypot(x,z);
    if (radius<.0001) return delta.set(0,0,0);
    const nx=x/radius, nz=z/radius, bend=nx*bendX+nz*bendZ;
    let bulge;
    if (sleeve) {
      const outer=.5+.5*nx*sign;
      bulge=shoulder*outer*(.013*g.lift+.007*g.cross+.004*Math.abs(Math.sin(twist)))+
        axilla*(outer-.38)*.009*g.reach+.004*belly;
    } else {
      const biceps=Math.max(0,bend)**2, triceps=Math.max(0,-bend)**2;
      const epicondyle=(1-Math.min(1,Math.abs(bend)))**3;
      const radial=Math.max(0,nx*radialX)**4, ulna=Math.max(0,nx*ulnarX+nz*ulnarZ)**7;
      const flexor=biceps*biceps*(.58+.42*nx*radialX);
      const lateralShift=controls.elbow ? controls.elbow.carry*(nx*controls.elbow.axis.dot(across)+nz*controls.elbow.axis.dot(axis)) : 0;
      bulge=belly*(.013*biceps*(1+.24*Math.cos(twist))+.005*epicondyle-.005*triceps)
        +joint*(.006*epicondyle+.009*triceps*flex+.012*lateralShift)
        +proximal*(.004*radial+.006*grip*biceps+.003*(1-.38*grip)*triceps)
        +tendons*(.005*ulna+.003*radial+.0025*grip*flexor)*cuffFade;
      // The two styloids are offset along the arm. The radial prominence
      // extends further towards the thumb, the ulnar head lies proximally.
      // The soft waist lies just proximal to the wrist crease. Let the radial
      // contour widen into the thenar heel instead of ending a taper abruptly.
      bulge+=radialStyloid*radial+ulnarStyloid*ulna;
    }
    return delta.copy(across).multiplyScalar(span*nx*bulge).addScaledVector(axis,span*nz*bulge);
  };
  return section;
}

export function legRelief(t, lateral, anterior, side, bend) {
  const outer=lateral*(side===0?1:-1), front=Math.max(0,anterior), back=Math.max(0,-anterior);
  const quads=bell(t,.48,.29)*(.017*front**2+.008*Math.max(0,outer));
  const hamstrings=bell(t,.49,.28)*.013*back**2;
  const patella=bell(t,1-.052*bend,.105)*(.013+.013*bend)*front**3;
  const hollow=bell(t,1.02,.11)*.014*bend*back**2;
  const calf=bell(t,1.37+.042*outer,.22)*(.021*back**2+.008*Math.abs(lateral));
  const malleolus=bell(t,1.90+.033*outer,.065)*.010*Math.abs(lateral)**4;
  const achilles=bell(t,1.83,.175)*.011*back**8;
  return quads+hamstrings+patella-hollow+calf+malleolus+achilles;
}

// Bridge the common waistband to each observed thigh. The medial half of each
// upper ring shares the sagittal seam until the fabric separates at the crotch.
export function trouserYoke(rim, nextRim, pelvis, hips, span, hipWidth, side, steps) {
  const sign=side===0 ? 1 : -1, center=new Vector3(), out=[];
  for (const p of rim) center.add(p);
  center.divideScalar(rim.length);
  const sections=rim.map((p,j)=>{
    const delta=p.clone().sub(center);
    const angle=Math.atan2(sign*delta.dot(hips.x),delta.dot(hips.z));
    return {p,continuation:p.clone().sub(nextRim[j]),x:Math.sin(angle),z:Math.cos(angle)};
  });
  for(let i=0;i<steps;i++) {
    const t=i/(steps-1);
    const breadth=Math.min(.415*span,.55*hipWidth)*(1+.085*Math.sin(Math.PI*t));
    const depth=span*(.18+.026*Math.sin(Math.PI*t));
    for(const {p,continuation,x,z} of sections) {
      const inner=Math.max(0,-x), lift=span*(.072-.29*t-.090*inner*t);
      const taper=smoothstep(t,lerp(.12,.64,inner),1);
      const upper=pelvis.clone().addScaledVector(hips.x,sign*breadth*Math.max(-.085,x))
        .addScaledVector(hips.z,depth*z-.028*span*t*(1-z)*.5).addScaledVector(hips.y,lift);
      const end=p.clone().addScaledVector(continuation,3.4*(1-t)*smoothstep(t,.42,.90));
      out.push(upper.lerp(end,taper));
    }
  }
  return out;
}

export function shoeCollar(ankle,knee,heel,toe,lateral,span,steps,sides) {
  if(![ankle,knee,heel,toe].every(Boolean))return [];
  const along=knee.clone().sub(ankle).normalize(), length=heel.distanceTo(toe);
  const frame=bodyFrame(lateral,along);
  if(!frame || length<1e-5 || span<1e-5)return [];
  const forward=toe.clone().sub(heel).normalize();
  const station=heel.clone().lerp(ankle,.45).addScaledVector(forward,length*.085);
  const top=ankle.clone().addScaledVector(along,.057*span), out=[];
  for(let i=0;i<steps;i++) {
    const t=i/(steps-1), center=top.clone().lerp(station,t);
    const width=lerp(.057*span,.105*length,t), depth=lerp(.048*span,.098*length,t);
    for(let j=0;j<sides;j++) {
      const a=2*Math.PI*j/sides;
      out.push(center.clone().addScaledVector(frame.x,width*Math.sin(a)).addScaledVector(frame.z,depth*Math.cos(a)));
    }
  }
  return out;
}

// Heel, midfoot, metatarsal heads and toes have different widths and sole heights.
export function footSkin(heel, toe, ankle, lateral, side, steps, sides, forefootSupport=0) {
  if (!heel || !toe || !ankle) return [];
  const line=toe.clone().sub(heel), length=line.length();
  if (!validSize(length)) return [];
  line.divideScalar(length);
  const across=lateral.clone().addScaledVector(line,-lateral.dot(line)).normalize();
  if (across.lengthSq()<.5) return [];
  const vertical=line.clone().cross(across).normalize();
  if (vertical.dot(up)<0) vertical.negate();
  const inset=clamp(ankle.clone().sub(heel).dot(line)/length,.06,.54);
  const ankleHeight=clamp(ankle.clone().sub(heel).dot(vertical)/length,.16,.57);
  const toeLift=clamp((heel.y-toe.y)/length,0,.67);
  const groundDirection=line.clone().addScaledVector(up,-line.dot(up)).normalize();
  const distal=groundDirection.lengthSq()>.5 ? line.clone().lerp(groundDirection,forefootSupport).normalize() : line;
  const ball=toe.clone().addScaledVector(distal,-length*.27);
  const vertices=[];
  for (let row=0;row<steps;row++) {
    const t=row/(steps-1), angle=Math.PI*t;
    const radius=(.125+.058*bell(t,.72,.19)-.040*bell(t,.36,.20))*Math.sin(angle)**.38;
    const upper=.063+.88*ankleHeight*bell(t,inset,.22)+.043*bell(t,.55,.27);
    const station=t<.73 ? heel.clone().lerp(ball,t/.73) : ball.clone().lerp(toe,(t-.73)/.27);
    const surfaceUp=vertical.clone().lerp(up,forefootSupport*smoothstep(t,.62,.84)).normalize();
    for (let col=0;col<sides;col++) {
      const theta=2*Math.PI*col/sides, x=Math.sin(theta), y=Math.cos(theta);
      const inner=Math.max(0,-x*(side===0?1:-1));
      const arch=.092*bell(t,.43,.20)*(.18+.82*inner);
      const sole=-.048+arch, roof=upper*(.50+.50*Math.max(0,y));
      const height=lerp(sole,roof,(y+1)*.5)*Math.sin(angle)**.33;
      const center=station.clone().addScaledVector(surfaceUp,-length*toeLift*.045*bell(t,.74,.15));
      vertices.push(center.addScaledVector(across,length*radius*x).addScaledVector(surfaceUp,length*height));
    }
  }
  return vertices;
}

// A flat bilateral ground candidate and three sequential stationary samples are
// required to acquire an anchor. Releasing the heel leaves the toe free to pivot.
export function plantedFoot(memory, points, side, span, clock, segment) {
  const heel=points[29+side], toe=points[31+side], ankle=points[27+side];
  const otherHeel=points[30-side], otherToe=points[32-side];
  if (!heel || !toe || !ankle || !otherHeel || !otherToe || !validSize(span) || !Number.isFinite(clock)) {
    Object.keys(memory).forEach(k=>delete memory[k]);
    return {heel,toe};
  }
  if (memory.time===clock && memory.segment===segment) return memory.result;
  const dt=(clock-(memory.time ?? clock))/1e6;
  const sequential=memory.segment===segment && dt>0 && dt<.20;
  const lowest=Math.min(otherHeel.y,otherToe.y,heel.y,toe.y);
  const ground=sequential && Number.isFinite(memory.ground) ? Math.min(lowest,memory.ground) : lowest;
  const flat=Math.abs(heel.y-toe.y)<span*.085 && Math.max(heel.y,toe.y)-ground<span*.10;
  const speed=sequential && memory.last ? Math.max(heel.distanceTo(memory.last[0]),toe.distanceTo(memory.last[1]))/(span*dt) : Infinity;
  const sustained=sequential && memory.anchor && Math.max(heel.distanceTo(memory.anchor[0]),toe.distanceTo(memory.anchor[1]))<span*.043;
  const previousToe=sequential && (memory.anchor?.[1] || memory.toeAnchor);
  const pivot=previousToe && toe.y-ground<span*.062 && toe.distanceTo(previousToe)<span*.036 &&
    heel.y-toe.y>span*.035;
  if (!flat || !sequential || (!sustained && (memory.anchor || speed>.24))) {memory.count=0;memory.anchor=null;}
  if (flat && speed<=.24 && ++memory.count>=3 && !memory.anchor) memory.anchor=[heel.clone(),toe.clone()];
  if (!sustained && memory.anchor && speed>.24) memory.anchor=null;
  memory.time=clock; memory.segment=segment; memory.last=[heel.clone(),toe.clone()];
  memory.toeAnchor=pivot ? previousToe : null;
  // Re-estimate the reference after losing all contacts to permit a camera cut.
  memory.ground=memory.anchor || pivot ? ground : lowest;
  memory.result=memory.anchor ? {heel:memory.anchor[0],toe:memory.anchor[1],forefootSupport:1}
    : {heel,toe:pivot ? previousToe : toe,forefootSupport:pivot ? 1 : 0};
  return memory.result;
}

export const AXIS_Y = new THREE.Vector3(0, 1, 0);
export const AXIS_Z = new THREE.Vector3(0, 0, 1);
export const RING_STEPS = 28;

export function midpoint(a, b) {
  return a && b ? a.clone().lerp(b, 0.5) : null;
}

export function setSurface(object, vertices, triangles) {
  const geometry = object.geometry;
  const positions = geometry.attributes.position;
  const support = geometry.userData.support ??= new Uint8Array(positions.count);
  let changed = geometry.userData.triangles !== triangles || geometry.userData.vertexCount !== vertices.length;
  for (let i = 0; i < vertices.length; i++) {
    const point = vertices[i];
    const present = Number(Boolean(point));
    if (support[i] !== present) changed = true;
    support[i] = present;
    positions.setXYZ(i, point?.x ?? 0, point?.y ?? 0, point?.z ?? 0);
  }
  if (changed) {
    let length = 0;
    const indices = geometry.index.array;
    for (const [a, b, c] of triangles) {
      if (!vertices[a] || !vertices[b] || !vertices[c]) continue;
      indices[length++] = a;
      indices[length++] = b;
      indices[length++] = c;
    }
    geometry.setDrawRange(0, length);
    geometry.index.needsUpdate = true;
    geometry.userData.triangles = triangles;
    geometry.userData.vertexCount = vertices.length;
  }
  object.visible = geometry.drawRange.count > 0;
  positions.needsUpdate = true;
  if (object.visible) {
    const normal = geometry.attributes.normal;
    updateSmoothNormals(positions.array, normal.array, geometry.index.array, geometry.drawRange.count);
    normal.needsUpdate = true;
  }
}

export function axisFrame(left, right, up) {
  if (!left || !right || !up) return null;
  return bodyFrame(left.clone().sub(right),up);
}

function sampleCenter(points, t) {
  const i = Math.min(Math.floor(t), points.length - 2);
  const a = points[i];
  const b = points[i + 1];
  if (!a || !b) return null;
  const u = t - i;
  const segment = b.clone().sub(a);
  const distance = segment.length();
  if (distance < 0.00001) return null;
  const direction = segment.clone().normalize();
  const before = points[i - 1];
  const after = points[i + 2];
  const outgoing = before ? b.clone().sub(before).normalize().multiplyScalar(distance * 0.89) : segment;
  const incoming = after ? after.clone().sub(a).normalize().multiplyScalar(distance * 0.89) : segment;
  const u2 = u * u;
  const u3 = u2 * u;
  const center = a.clone().multiplyScalar(2 * u3 - 3 * u2 + 1).addScaledVector(b, -2 * u3 + 3 * u2)
    .addScaledVector(outgoing, u3 - 2 * u2 + u).addScaledVector(incoming, u3 - u2);
  const tangent = segment.clone().multiplyScalar(6 * u - 6 * u2)
    .addScaledVector(outgoing, 3 * u2 - 4 * u + 1).addScaledVector(incoming, 3 * u2 - 2 * u).normalize();
  return {center, tangent: tangent.lengthSq() > 0.5 ? tangent : direction};
}

export function profileAt(t, samples) {
  const i = samples.findIndex(([time]) => time >= t);
  if (i <= 0) return samples[i === 0 ? 0 : samples.length - 1][1];
  const [a, x] = samples[i - 1];
  const [b, y] = samples[i];
  const fraction = (t - a) / (b - a);
  return THREE.MathUtils.lerp(x, y, fraction * fraction * (3 - 2 * fraction));
}

function transportSamples(points, times, normal = AXIS_Z, centerAt = sampleCenter) {
  let transported = null;
  return times.map(time => {
    const pose = centerAt(points, time);
    if (!pose) {
      transported = null;
      return null;
    }
    const {center, tangent} = pose;
    const axis = (transported || normal).clone();
    axis.addScaledVector(tangent, -axis.dot(tangent)).normalize();
    if (axis.lengthSq() < 0.5) axis.copy(AXIS_Y).cross(tangent).normalize();
    if (axis.lengthSq() < 0.5) axis.set(1, 0, 0);
    transported = axis;
    return {center, tangent, axis, across: tangent.clone().cross(axis).normalize()};
  });
}

function sweep(model, points, start, end, width, profile, {normal = AXIS_Z, oval = 0.82, folds = 0, relief = null, centerAt = sampleCenter} = {}) {
  const vertices = [];
  const times = Array.from({length: model.steps}, (_, i) => THREE.MathUtils.lerp(start, end, i / (model.steps - 1)));
  for (let joint = Math.ceil(start); joint < end; joint++) {
    const step = Math.round((joint - start) / (end - start) * (model.steps - 1));
    if (step > 0 && step < model.steps - 1) times[step] = joint;
  }
  const samples = transportSamples(points, times, normal, centerAt);
  for (let i = 0; i < samples.length; i++) {
    const t = times[i];
    const pose = samples[i];
    if (!pose || !width) {
      vertices.push(...Array(model.sides).fill(null));
      continue;
    }
    const {center, axis, across} = pose;
    const radius = profileAt(t, profile) * width;
    for (let j = 0; j < model.sides; j++) {
      const angle = (j * 2 * Math.PI) / model.sides;
      const ripples = 1 + folds * Math.sin(t * 16 + angle * 2) * Math.cos(angle + t * 11);
      const x=Math.sin(angle), z=Math.cos(angle), extra=relief ? width*relief(t,x,z,pose) : 0;
      vertices.push(center.clone().addScaledVector(across, (radius * ripples + extra) * x)
        .addScaledVector(axis, (radius * oval * ripples + extra) * z));
    }
  }
  setSurface(model.surface, vertices, model.triangles);
}

const vector = () => new Vector3();
const trace = (a,b) => vector().subVectors(b,a);
const finite = point => point != null && Number.isFinite(point.x + point.y + point.z);
const ease = value => {
  const t = Math.min(1,Math.max(0,value));
  return t*t*(3-2*t);
};
const keepPose = pose => pose;

export const MAX_MANUS_ARM_TISSUE = 0.012;

/**
 * Adapt the posed bisector and rounded fold separation in MANUS joint-tissue.js
 * to the Avatar's already transported anatomical sections. The resultant warp
 * is evaluated by the existing Blender deformer before it updates mesh normals.
 */
export function createArmTissue(joints, span) {
  if (!joints?.every(finite) || joints.length !== 3 || !(span > .0001) || !Number.isFinite(span)) return keepPose;
  const [shoulder, elbow, wrist] = joints;
  const upper = trace(shoulder, elbow);
  const lower = trace(elbow, wrist);
  if (Math.min(upper.lengthSq(), lower.lengthSq()) < 1e-10) return keepPose;
  upper.normalize();
  lower.normalize();
  // Same elbow activation as MANUS; a smooth ramp avoids a discontinuity at the threshold.
  const activation = ease((.62 - upper.dot(lower)) / .95);
  const bisector = upper.clone().add(lower);
  if (!activation || bisector.lengthSq() < .025) return keepPose;
  bisector.normalize();
  const inside = lower.clone().sub(upper).normalize();
  const width = span * .019;
  const maxDisplacement = span * MAX_MANUS_ARM_TISSUE;

  return (pose, level, strength=1) => {
    // Leave the proximal shirt overlap, exact elbow seam, and carpal fit alone.
    if (!pose || !Number.isFinite(level) || level <= .66 || level >= 1.40 || level === 1) return pose;
    const distance = Math.abs(level - 1);
    const envelope = strength * activation * ease(distance / .075) * (1 - ease((distance - .14) / .20));
    if (!envelope) return pose;
    const previousWarp = pose.warp;
    const local = trace(elbow, pose.center);
    const original = vector();
    const result = vector();
    const side = Math.sign(level - 1);
    const margin = span * .008 * ease(distance / .16);

    return {...pose, warp(x, z, index) {
      const inherited = previousWarp?.(x, z, index);
      if (inherited) result.copy(inherited);
      else result.set(0, 0, 0);
      original.copy(local).addScaledVector(pose.across, x * span).addScaledVector(pose.axis, z * span).add(result);
      const concavity = ease((original.dot(inside) / span + .014) / .080);
      const along = side * original.dot(bisector);
      const edge = margin + width;
      if (concavity && along < edge) {
        const rounded = margin + width * Math.exp((along - edge) / width);
        const displacement = Math.min(maxDisplacement, rounded - along) * concavity * envelope;
        result.addScaledVector(bisector, side * displacement);
      }
      return result;
    }};
  };
}

const identityMatrix = new THREE.Matrix4();
const NECK_PROFILE = [[0, 1.12], [0.39, 0.84], [0.72, 0.80], [1, 1.04]];
const ARM_PROFILE = [[0.46, 0.087], [0.77, 0.077], [1, 0.064], [1.27, 0.075], [1.53, 0.066],
  [1.83, 0.066], [2, 0.061]];
const SLEEVE_PROFILE = [[0, 0.091], [0.19, 0.112], [0.37, 0.106], [0.58, 0.091], [0.62, 0.091]];
const CUFF_PROFILE = [[0.57, 0.092], [0.60, 0.095], [0.635, 0.093], [0.64, 0.089]];
const PANTS_PROFILE = [[0, 0.111], [0.27, 0.132], [0.79, 0.095], [1, 0.088], [1.39, 0.098], [2, 0.065]];

function rings(center, frame, width, depth, fold = 0, neckLine = 0) {
  return Array.from({length: RING_STEPS}, (_, step) => {
    const angle = (step / RING_STEPS) * Math.PI * 2;
    const wrinkle = Math.sin(angle * 5) * fold;
    return center.clone().addScaledVector(frame.x, Math.sin(angle) * width * (1 + wrinkle))
      .addScaledVector(frame.z, Math.cos(angle) * depth * (1 + wrinkle))
      .addScaledVector(frame.y, -Math.max(0, Math.cos(angle)) * neckLine);
  });
}

export function poseBody(rig, points, faceSize, capture, quality=1, projected=true) {
  const leftShoulder = points[11];
  const rightShoulder = points[12];
  const shoulder = midpoint(leftShoulder, rightShoulder);
  const pelvis = midpoint(points[23], points[24]);
  const span = leftShoulder && rightShoulder ? leftShoulder.distanceTo(rightShoulder) : 0;
  const frame = thoraxFrame(leftShoulder,rightShoulder,pelvis);
  const limbFrame = shoulder && axisFrame(leftShoulder,rightShoulder,pelvis ? shoulder.clone().sub(pelvis) : AXIS_Y);
  const hipDistance=pelvis && points[23].distanceTo(points[24]);
  const proportions=bodyProportions(capture?.anthropometry?.body,span,hipDistance);
  const hips=pelvis && bodyFrame(points[23].clone().sub(points[24]),limbFrame?.y || AXIS_Y);
  const activeShoulders = frame && span>.001;
  const girdles=[0,1].map(i=>activeShoulders ? {
    ...shoulderGirdle(points[11+i],points[13+i],frame,i),
    height:clamp(points[11+i].clone().sub(shoulder).dot(frame.y)/span,-SHOULDER_FIT.heightResidual,SHOULDER_FIT.heightResidual),
  } : {lift:0,reach:0,cross:0,height:0});
  const armGirdles = [0,1].map(i=>limbFrame && shoulderGirdle(points[11+i],points[13+i],limbFrame,i));
  const authored = rig.blenderAnatomy;
  const coveredWaist=Boolean(authored?.torso && hips && frame && span>.001);
  if (authored) {
    const {lsaShoulders, lsaChestBasis} = authored.shirt;
    lsaShoulders.value.w = 0;
    if (frame && span > .001) {
      lsaShoulders.value.set(shoulder.x, shoulder.y, shoulder.z, span);
      lsaChestBasis.value.setFromMatrix4(identityMatrix.makeBasis(frame.x, frame.y, frame.z));
    }
  }
  if (frame && span > 0.001) {
    const waist = pelvis || shoulder.clone().addScaledVector(frame.y, -proportions.trunk);
    const waistWidth = proportions.hip*.57;
    const collar = shoulder.clone().addScaledVector(frame.y, span * 0.175)
      .addScaledVector(frame.z, -span * 0.023);
    const shoulderLine = shoulder.clone().addScaledVector(frame.y, span * 0.008);
    const neckFrame = limbFrame || frame;
    const neckCollar = shoulder.clone().addScaledVector(neckFrame.y, span*.175).addScaledVector(neckFrame.z,-span*.023);
    const neckShoulderLine = shoulder.clone().addScaledVector(neckFrame.y,span*.008);
    const skinDepth = span * 0.23;
    const centered = ratio => shoulder.clone().lerp(waist, ratio);
    const neckDrop = span * 0.068;
    if (!authored?.torso) {
      const verts = [
        ...rings(neckCollar, neckFrame, span * 0.152, skinDepth * 0.56, 0, neckDrop),
        ...rings(collar.clone().lerp(shoulderLine, 0.48), frame, span * 0.29, skinDepth * 0.68, 0, neckDrop * 0.60),
        ...rings(shoulderLine, frame, span * 0.515, skinDepth * 0.77, 0.018),
        ...rings(centered(0.18), frame, span * 0.527, skinDepth * 0.94, 0.029),
        ...rings(centered(0.34), frame, span * 0.492, skinDepth, 0.018),
        ...rings(centered(0.59), frame, span * 0.44, skinDepth * 0.94, 0.017),
        ...rings(centered(0.82), frame, waistWidth * 1.04, skinDepth * 0.90, 0.025),
        ...rings(waist, frame, waistWidth, skinDepth * 0.86, 0.022),
      ];
      setSurface(rig.torso.surface, verts, rig.torso.triangles);
    }
    if (authored?.torso) {
      const samples = authored.torso.levels.map(level => {
        // Preserve the existing neck seam, then release its orientation below the rim.
        const neckWeight = 1-smoothstep(level,.067,.19);
        const upper=neckWeight===1 ? neckFrame : neckWeight===0 ? frame
          : bodyFrame(frame.x.clone().lerp(neckFrame.x,neckWeight),frame.y.clone().lerp(neckFrame.y,neckWeight)) || frame;
        const localGirdles=neckWeight && limbFrame ? girdles.map((g,side)=>({
          lift:lerp(g.lift,armGirdles[side].lift,neckWeight),reach:lerp(g.reach,armGirdles[side].reach,neckWeight),
          cross:lerp(g.cross,armGirdles[side].cross,neckWeight),height:g.height*(1-neckWeight),
        })) : girdles;
        const basis=hips || upper;
        const line=neckWeight===1 ? neckShoulderLine : neckWeight ? shoulderLine.clone().lerp(neckShoulderLine,neckWeight) : shoulderLine;
        const rim=neckWeight===1 ? neckCollar : neckWeight ? collar.clone().lerp(neckCollar,neckWeight) : collar;
        const section=spineSection(level,line,rim,waist,upper,basis,span,proportions.hip,localGirdles);
        if (coveredWaist && level>.82) {
          // Leave ease over the waistband so the hem forms a continuous outer edge.
          const hem=THREE.MathUtils.smoothstep(level,.82,.99);
          section.across.multiplyScalar(1+.13*hem);
          section.axis=section.axis.clone().multiplyScalar(1+.20*hem);
          section.center.addScaledVector(basis.y,-span*.048*hem);
        }
        return section;
      });
      authored.torso.sync(samples, span);
    }
    if (!authored?.torso) {
      const innerCollar = neckCollar.clone().addScaledVector(neckFrame.y, span * 0.016);
      const outerCollar = neckCollar.clone().lerp(neckShoulderLine, 0.19);
      setSurface(rig.collar.surface, [
        ...rings(innerCollar, neckFrame, span * 0.144, skinDepth * 0.55, 0, neckDrop),
        ...rings(neckCollar, neckFrame, span * 0.159, skinDepth * 0.58, 0, neckDrop),
        ...rings(outerCollar, neckFrame, span * 0.213, skinDepth * 0.64, 0, neckDrop * 0.82),
      ], rig.collar.triangles);
      setSurface(rig.hem.surface, [
        ...rings(centered(0.95), frame, waistWidth * 1.025, skinDepth * 0.89, 0.022),
        ...rings(waist, frame, waistWidth * 1.013, skinDepth * 0.872, 0.022),
      ], rig.hem.triangles);
    } else {
      rig.collar.surface.visible = rig.hem.surface.visible = false;
    }
    const throat = faceSize.skullBase || midpoint(points[7], points[8]);
    const neck = [neckCollar.clone().lerp(neckShoulderLine, .58), throat];
    const segment = capture?.segment_id;
    const clock=capture?.timestamp_us;
    if (rig.neckSegment!==segment || clock<rig.neckClock || clock-rig.neckClock>300000) rig.neckRatio=null;
    rig.neckSegment=segment;rig.neckClock=clock;
    const curve=cervicalCurve(neck[0],throat,neckFrame,faceSize.orientation,span,rig.neckRatio,faceSize.neckAttachment);
    if (curve) rig.neckRatio=curve.neutral;
    if (authored?.neck) {
      authored.neck.sync(curve ? authored.neck.levels.map(t=>curve.at(t)) : [], span);
      authored.fitCollar?.(neckFrame,span);
    } else {
      sweep(rig.neck, neck, 0, 1, Math.max(span * .122, faceSize.width * .235),
        NECK_PROFILE, {normal: neckFrame.z, oval: .83,centerAt:curve ? (_,t)=>curve.at(t) : sampleCenter});
    }
  } else {
    for (const object of [rig.torso, rig.collar, rig.hem, rig.neck]) object.surface.visible = false;
    authored?.torso?.sync([], 0);
    authored?.neck?.sync([], 0);
  }
  const joinedLegs=Boolean(pelvis && hips && span>.001 && points[25] && points[26]);
  if (pelvis && hips && span>.001 && !joinedLegs) {
    const vertices=[], shape=rig.pelvisShape;
    for(let i=0;i<shape.steps;i++) {
      const t=i/(shape.steps-1), low=THREE.MathUtils.smoothstep(t,.54,1);
      const covered=coveredWaist ? 1-THREE.MathUtils.smoothstep(t,.04,.55) : 0;
      const breadth=proportions.hip*(.60+.036*Math.sin(Math.PI*t)-.33*low-.078*covered);
      const depth=span*(.192+.029*Math.sin(Math.PI*t)-.083*low-.041*covered);
      const center=pelvis.clone().addScaledVector(hips.y,span*(.105-.335*t-.042*covered))
        .addScaledVector(hips.z,-span*.027*Math.sin(Math.PI*t));
      vertices.push(...rings(center,hips,breadth,depth));
    }
    setSurface(shape.surface,vertices,shape.triangles);
  } else rig.pelvisShape.surface.visible=false;
  rig.limbs.forEach(({spec, shape, sleeve, cuff, foot, shoeTop, yoke, stance}, index) => {
    const [a, b, c] = spec.joints.map(slot => points[slot]);
    const side = index % 2;
    const observedWrist = spec.arm ? points[HAND_OFFSETS[side]] : null;
    const endpoint = observedWrist || c;
    const scale = span || faceSize.width * 2.1 || (a && b ? a.distanceTo(b) * 1.18 : 0);
    const joints = [a, b, endpoint];
    if (spec.arm) {
      const hand = rig.handModels[side];
      const handAxes = observedWrist && palmAxes(points, HAND_OFFSETS[side]);
      if (handAxes && hand.motion?.width) handAxes.width = hand.motion.width;
      hand.anatomyArm = joints;
      const socket = activeShoulders && a ? shoulderSocket(a,shoulder,frame,span,side,girdles[side]) : null;
      const shoulderFit = socket && b ? {
        center:socket,
        root:shoulder.clone().addScaledVector(frame.x,(side===0 ? 1 : -1)*span*.21)
          .addScaledVector(frame.y,span*(-.006+.12*girdles[side].height)),
      } : null;
      const controls={side,shoulderFit,girdle:armGirdles[side],
        armGirth:proportions.armGirth[side],forearmGirth:proportions.forearmGirth[side],
        tissue:rig.dynamicTissue,
        grip:handClosure(points,HAND_OFFSETS[side]),quality,clock:capture?.timestamp_us,segment:capture?.segment_id};
      controls.elbow=elbowKinematics(hand.elbowHistory ??= {},joints,limbFrame,side,controls.clock,controls.segment);
      const wristFrame = fitBlenderArm(authored?.arms[index], joints, span, null, handAxes, hand.authoredPalm?.wristRadii,0,controls);
      hand.anatomyShoulder=authored?.arms[index]?.shoulderJoint ?? null;
      const shaderSocket=side===0 ? authored?.shirt.lsaSocketLeft : authored?.shirt.lsaSocketRight;
      if (socket && shaderSocket) shaderSocket.value.copy(hand.anatomyShoulder || socket);
      if (!authored?.arms[index]?.arm || !span) sweep(shape, joints, .46, 2, scale, ARM_PROFILE, {oval: .82});
      if (!authored?.arms[index]?.sleeve || !span) {
        sweep(sleeve, joints, 0, .62, scale, SLEEVE_PROFILE, {oval: .88, folds: .043});
        sweep(cuff, joints, .57, .64, scale, CUFF_PROFILE, {oval: .90, folds: .019});
      } else cuff.surface.visible = false;
      rig.handModels[side].wristFrame = rig.body.visible && observedWrist ? wristFrame : null;
    } else {
      if (a && hips && pelvis) joints[0]=a.clone().lerp(pelvis,.085).addScaledVector(hips.z,-scale*.020);
      const bend=a && b && c ? (1-b.clone().sub(a).normalize().dot(c.clone().sub(b).normalize()))*.5 : 0;
      const front=hips?.z || frame?.z || AXIS_Z, lateral=hips?.x || frame?.x || new THREE.Vector3(1,0,0);
      sweep(shape,joints,joinedLegs ? .36 : 0,2,scale,PANTS_PROFILE,{normal:front,oval:.86,folds:quality>.70 ? .022 : 0,
        centerAt:elbowCurve(joints,scale),relief:(t,x,z,pose)=>legRelief(t,x*Math.sign(pose.across.dot(lateral)),z,side,bend)});
      if (joinedLegs && shape.surface.visible) {
        const attr=shape.surface.geometry.attributes.position;
        const rim=Array.from({length:shape.sides},(_,i)=>new THREE.Vector3().fromBufferAttribute(attr,i));
        const nextRim=rim.map((_,i)=>new THREE.Vector3().fromBufferAttribute(attr,shape.sides+i));
        setSurface(yoke.surface,trouserYoke(rim,nextRim,pelvis,hips,span,proportions.hip,side,yoke.steps),yoke.triangles);
        const above=yoke.surface.geometry.attributes.normal,below=shape.surface.geometry.attributes.normal;
        const merged=new THREE.Vector3(), neighbor=new THREE.Vector3(), last=(yoke.steps-1)*yoke.sides;
        for(let i=0;i<shape.sides;i++) {
          merged.fromBufferAttribute(above,last+i).add(neighbor.fromBufferAttribute(below,i)).normalize();
          above.setXYZ(last+i,merged.x,merged.y,merged.z);below.setXYZ(i,merged.x,merged.y,merged.z);
        }
        above.needsUpdate=below.needsUpdate=true;
      } else yoke.surface.visible=false;
      // Ground inference is restricted to a complete lower body inside the image.
      const groundVisible=projected && [23,24,25,26,27,28,29,30,31,32].every(i=>{
        const xy=capture?.xy?.[i];
        return points[i] && xy && xy[0]>.012 && xy[0]<.988 && xy[1]>.012 && xy[1]<.988;
      }) && points[23].y>points[25].y && points[25].y>points[27].y &&
        points[24].y>points[26].y && points[26].y>points[28].y;
      const {heel,toe,forefootSupport}=plantedFoot(stance,points,side,span,groundVisible ? capture.timestamp_us : null,capture?.segment_id);
      const verts=footSkin(heel,toe,c,lateral,side,foot.steps,foot.sides,forefootSupport);
      if(verts.length) setSurface(foot.surface,verts,foot.triangles);
      else foot.surface.visible=false;
      const boot=shoeCollar(c,b,heel,toe,lateral,scale,shoeTop.steps,shoeTop.sides);
      if(boot.length) setSurface(shoeTop.surface,boot,shoeTop.triangles);
      else shoeTop.surface.visible=false;
    }
  });
}

function elbowBend(joints, span) {
  if (!joints.every(Boolean) || !span) return null;
  const [shoulder, elbow, wrist] = joints;
  const upper = elbow.clone().sub(shoulder), lower = wrist.clone().sub(elbow);
  const a = upper.length(), b = lower.length();
  if (Math.min(a, b) < .0001) return null;
  upper.divideScalar(a);
  lower.divideScalar(b);
  const cosine = THREE.MathUtils.clamp(upper.dot(lower), -.99, 1);
  const reach = Math.min(.28 * Math.min(a, b), span * .125, span * .10 * Math.sqrt((1 - cosine) / (1 + cosine)));
  return reach < .0001 ? null : {elbow,upper,lower,reach,distance:t=>(t-1)*(t<1?a:b)};
}

// The transported wrist frame continues to use the original quadratic chain.
function quadraticElbow(bend) {
  if (!bend) return sampleCenter;
  const {elbow,upper,lower,reach,distance}=bend;
  const p = elbow.clone().addScaledVector(upper, -reach);
  const q = elbow.clone().addScaledVector(lower, reach);
  return (_, t) => {
    const d = distance(t);
    if (Math.abs(d) >= reach) {
      const tangent = d < 0 ? upper : lower;
      return {center: elbow.clone().addScaledVector(tangent, d), tangent};
    }
    const u = .5 + d / (2 * reach);
    const center = p.clone().multiplyScalar((1-u)**2).addScaledVector(elbow, 2*u*(1-u)).addScaledVector(q, u*u);
    return {center, tangent: upper.clone().lerp(lower, u).normalize()};
  };
}

export function elbowCurve(joints, span) {
  return quadraticElbow(elbowBend(joints,span));
}

function roundedElbow(bend,span) {
  if (!bend) return null;
  const {elbow,upper,lower,reach,distance}=bend;
  const dot=THREE.MathUtils.clamp(upper.dot(lower),-1,1);
  const turn=Math.acos(dot);
  const inside=lower.clone().addScaledVector(upper,-dot);
  if (inside.lengthSq()<1e-6) return null;
  inside.normalize();
  const radius=reach/Math.tan(turn*.5);
  const entry=elbow.clone().addScaledVector(upper,-reach);
  const ease=span*.025;
  const gradient=.82*radius/reach;
  const axisTurn=new THREE.Quaternion();
  return (pose,level) => {
    const d=distance(level), excess=Math.abs(d)-reach;
    const transition=excess<=0 ? 0 : excess<ease ? excess*excess/(2*ease) : excess-ease*.5;
    // Releasing faster than cot(turn/2) makes the interior travel backwards again.
    const limit=radius+gradient*transition;
    if (excess>=0 && limit>=span*.24) return null;
    const arc=turn*THREE.MathUtils.clamp(.5+d/(2*reach),0,1);
    const s=Math.sin(arc), c=Math.cos(arc);
    const inward=inside.clone().multiplyScalar(c).addScaledVector(upper,-s);
    if (excess<0) {
      const tangent=upper.clone().multiplyScalar(c).addScaledVector(inside,s);
      axisTurn.setFromUnitVectors(pose.tangent,tangent);
      pose={...pose,tangent,center:entry.clone().addScaledVector(upper,radius*s).addScaledVector(inside,radius*(1-c)),
        across:pose.across.clone().applyQuaternion(axisTurn),axis:pose.axis.clone().applyQuaternion(axisTurn)};
    }
    return {pose,inward,limit};
  };
}

// Keep the inner skin and fabric on their side of the bend's centre of curvature.
function compressElbowSection(section, inward, limit, span, sleeve) {
  const upper=limit*(sleeve ? .96 : .88);
  const knee=.70*limit;
  const allowance=upper-knee;
  const dotX=span*section.across.dot(inward), dotZ=span*section.axis.dot(inward);
  const inherited=section.warp;
  const displacement=new THREE.Vector3();
  section.warp=(x,z,index)=>{
    const original=inherited?.(x,z,index);
    if (original) displacement.copy(original);
    else displacement.set(0,0,0);
    const offset=x*dotX+z*dotZ+displacement.dot(inward);
    if (offset>knee) {
      const compressed=knee-allowance*Math.expm1((knee-offset)/allowance);
      displacement.addScaledVector(inward,compressed-offset);
    }
    return displacement;
  };
  return section;
}

function shoulderCurve(fit, span, seatAt) {
  const joint = SHOULDER_FIT.socketLevel, join = .36;
  const end = seatAt(join), near = seatAt(join-.001);
  if (!end || !near) return null;
  const fromRoot = fit.center.clone().sub(fit.root), toUpperArm = end.center.clone().sub(fit.center);
  const incoming = fromRoot.clone().normalize(), outgoing = toUpperArm.clone().normalize();
  const jointSlope = incoming.clone().add(outgoing).normalize()
    .multiplyScalar(.85*Math.min(fromRoot.length()/joint,toUpperArm.length()/(join-joint)));
  const rootSlope = fromRoot.clone().multiplyScalar(.88/joint);
  const endSlope = end.center.clone().sub(near.center).multiplyScalar(1000);
  const turn = new Quaternion();
  const kinematics = level => {
    const proximal = level < joint;
    const width = proximal ? joint : join-joint;
    const t = (level-(proximal ? 0 : joint))/width, t2 = t*t, t3 = t2*t;
    const a = proximal ? fit.root : fit.center, b = proximal ? fit.center : end.center;
    const m = proximal ? rootSlope : jointSlope, n = proximal ? jointSlope : endSlope;
    const center = a.clone().lerp(b,3*t2-2*t3).addScaledVector(m,width*(t3-2*t2+t))
      .addScaledVector(n,width*(t3-t2));
    const tangent = b.clone().sub(a).multiplyScalar(6*t*(1-t)/width).addScaledVector(m,3*t2-4*t+1)
      .addScaledVector(n,3*t2-2*t).normalize();
    return {center,tangent};
  };
  return (pose,level) => {
    if (!pose || level>=join) return null;
    const {center,tangent}=kinematics(level);
    if (tangent.lengthSq()<.5) tangent.copy(pose.tangent);
    turn.setFromUnitVectors(pose.tangent,tangent);
    // Estimate the turn across a complete ring interval, including the shoulder knot.
    const radius=.020;
    const before=kinematics(Math.max(0,level-radius)).center;
    const after=kinematics(Math.min(join,level+radius)).center;
    const incoming=center.clone().sub(before), outgoing=after.sub(center);
    const step=Math.min(incoming.length(),outgoing.length());
    const inward=outgoing.normalize().sub(incoming.normalize());
    const change=inward.length();
    const fade=smoothstep(level,.03,.057)*(1-smoothstep(level,.23,.36));
    const limit=Math.max(span*.012,step/Math.max(change,1e-6)*.65)+(1-fade)*span*.25;
    inward.projectOnPlane(tangent).normalize();
    return {center,tangent,axis:pose.axis.clone().applyQuaternion(turn),across:pose.across.clone().applyQuaternion(turn),shoulderBend:{inward,limit}};
  };
}

export function fitBlenderArm(details, joints, span, shoulderInset, handAxes, palmRadii, startLevel = 0, controls = {}) {
  if (!details) return;
  if (!startLevel) details.shoulderJoint=null;
  const parts = [details.arm, details.sleeve].filter(Boolean);
  // Garment changes must preserve the transported frame of the observed wrist.
  const binding = details.baseSleeve || details.sleeve;
  const levels = details.levels ??= [...new Set([details.arm,binding].filter(Boolean).flatMap(part=>part.levels))].sort((a,b)=>a-b);
  const bend=elbowBend(joints,span);
  const centerAt=quadraticElbow(bend);
  const round=roundedElbow(bend,span);
  const samples = transportSamples(joints,levels,AXIS_Z,centerAt);
  const frames = new Map(levels.map((level, index) => [level, samples[index]]));
  const fitted = details.sleeve && details.sleeve !== binding;
  const girdle=controls.girdle;
  function seatSleeve(pose,level) {
    if (!pose) return null;
    const inset=shoulderInset && level<.35 ? 1-THREE.MathUtils.smoothstep(level,0,.35) : 0;
    const slide=girdle ? span*(.021*girdle.lift+.011*girdle.cross)*THREE.MathUtils.smoothstep(level,.10,.55)
      *(fitted ? 1-THREE.MathUtils.smoothstep(level,.58,.93) : 1) : 0;
    if (!inset && !slide) return pose;
    const center=pose.center.clone().addScaledVector(pose.tangent,-slide);
    if (inset) center.addScaledVector(shoulderInset,inset);
    return {...pose,center};
  }
  const proximal = !startLevel && details.sleeve && controls.shoulderFit
    ? shoulderCurve(controls.shoulderFit,span,level=>seatSleeve(centerAt(joints,level),level)) : null;
  if (!startLevel && details.sleeve && span>.001) {
    // The joint uses the same proximal centreline in every cut of sleeve.
    const {socketLevel} = SHOULDER_FIT;
    details.shoulderJoint=proximal ? controls.shoulderFit.center
      : seatSleeve(centerAt(joints,socketLevel),socketLevel)?.center ?? null;
  }
  let station=0;
  const sleeveFrames = fitted && !startLevel ? new Map(details.sleeve.levels.map(level => {
    if (frames.has(level)) return [level,frames.get(level)];
    const pose = centerAt(joints,level);
    if (!pose) return [level,null];
    while (station+1<levels.length && levels[station+1]<level) ++station;
    const previous = samples[station];
    const axis = (previous?.axis || AXIS_Z).clone().projectOnPlane(pose.tangent).normalize();
    if (axis.lengthSq()<.5) axis.copy(AXIS_Y).cross(pose.tangent).normalize();
    if (axis.lengthSq()<.5) axis.set(1,0,0);
    return [level,{...pose,axis,across:pose.tangent.clone().cross(axis).normalize()}];
  })) : null;
  const wrist = details.arm && span > 0 && frames.get(2);
  if (wrist && handAxes?.along) {
    const along=carpalDirection(wrist.tangent,handAxes);
    const length=joints[1].distanceTo(joints[2]);
    const reach=Math.min(.34*length,.82*handAxes.width);
    const start=2-reach/Math.max(length,1e-8);
    for (const [level,pose] of frames) {
      if(pose && level>start) frames.set(level,wristSection(pose,level,wrist.tangent,along,reach,start));
    }
    if (sleeveFrames) for (const [level,pose] of sleeveFrames) {
      if(pose && level>start) sleeveFrames.set(level,wristSection(pose,level,wrist.tangent,along,reach,start));
    }
  }
  const carpus=wrist && frames.get(2);
  const neutralRadii = details.arm?.wristRadii;
  const fit = wrist && neutralRadii && handAxes && palmRadii;
  const radii = neutralRadii?.map((r, i) => fit
    ? THREE.MathUtils.clamp(palmRadii[i]*handAxes.width, .65*r*span, 1.8*r*span) : r*span);
  if(fit && handAxes.along && handAxes.normal) {
    // Linear blending across a bent joint shortens its cross-section in the
    // plane of flexion. Share a bounded volume compensation across both skins.
    const compression=wrist.tangent.clone().addScaledVector(handAxes.along,-wrist.tangent.dot(handAxes.along));
    if(compression.lengthSq()>1e-6) {
      compression.normalize();
      const gain=Math.min(.15,1/Math.sqrt(Math.max(.25,(1+wrist.tangent.dot(handAxes.along))*.5))-1);
      radii[0]*=1+gain*compression.dot(handAxes.across)**2;
      radii[1]*=1+gain*compression.dot(handAxes.normal)**2;
    }
  }
  let twist = 0;
  if (fit) {
    const radial=handAxes.across.clone();
    if(handAxes.along)radial.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(handAxes.along,carpus.tangent));
    radial.addScaledVector(carpus.tangent,-radial.dot(carpus.tangent));
    if (radial.lengthSq() > .035) {
      radial.normalize();
      const oriented=handAxes.along && handAxes.normal && (controls.side===0 || controls.side===1);
      const sign=oriented ? (controls.side===0 ? -1 : 1) : (radial.dot(carpus.across)<0 ? -1 : 1);
      controls={...controls,radialSign:sign};
      radial.multiplyScalar(sign);
      const agreement = carpus.across.dot(radial);
      const angle=Math.atan2(carpus.tangent.dot(carpus.across.clone().cross(radial)), agreement);
      twist=oriented ? angle : angle*THREE.MathUtils.smoothstep(agreement,0,.18);
      const previous=details.rotationSample;
      if (oriented && Number.isFinite(controls.clock)) {
        const dt=controls.clock-(previous?.clock ?? -Infinity);
        if (previous?.segment===controls.segment && dt>=0 && dt<200000)
          twist+=2*Math.PI*Math.round((previous.angle-twist)/(2*Math.PI));
        details.rotationSample={angle:twist,clock:controls.clock,segment:controls.segment};
      }
    }
  }
  const tissue = details.arm && controls.tissue !== false ? createArmTissue(joints, span) : null;
  let cuff = carpus;
  for (const part of parts) {
    const sleeve = part === details.sleeve;
    if (startLevel && sleeve) continue;
    const sections = part.levels.map(level => {
      if (level < startLevel) return null;
      let pose = (sleeve && sleeveFrames ? sleeveFrames : frames).get(level);
      if (fit && (!sleeve || fitted) && pose && level > 1.18) {
        const blend = THREE.MathUtils.smoothstep(level, 1.18, 2);
        const across = pose.across.clone().applyAxisAngle(pose.tangent, twist*blend);
        const axis = pose.axis.clone().applyAxisAngle(pose.tangent, twist*blend);
        if (level === 2) cuff = {...pose, across: across.clone(), axis: axis.clone()};
        across.multiplyScalar(THREE.MathUtils.lerp(1, radii[0]/(neutralRadii[0]*span), blend));
        axis.multiplyScalar(THREE.MathUtils.lerp(1, radii[1]/(neutralRadii[1]*span), blend));
        pose={...pose, across, axis};
      }
      if (sleeve) pose=proximal?.(pose,level) || seatSleeve(pose,level);
      if (!pose || level >= 2) return pose;
      const elbow=round?.(pose,level);
      const section = armSection(elbow?.pose || pose,level,joints,span,twist,controls,sleeve);
      // The round elbow already keeps the inner walls apart. Keep a shallower
      // tissue crease there so the two corrections do not compete for space.
      const shaped=sleeve || !tissue ? section : tissue(section,level,elbow ? .24 : 1);
      if (pose.shoulderBend) return compressElbowSection(shaped,pose.shoulderBend.inward,pose.shoulderBend.limit,span,sleeve);
      return elbow ? compressElbowSection(shaped,elbow.inward,elbow.limit,span,sleeve) : shaped;
    });
    part.sync(sections, span, false, fit && part===details.arm ? wristNormals(part,{...cuff,radii},true) : null,
      0,Boolean(startLevel));
  }
  return cuff ? {...cuff, span, radii} : null;
}
