import {MathUtils, Quaternion, Vector3} from './vendor/three/three.module.min.js';

const {clamp, lerp, smoothstep} = MathUtils;
const bell = (value, center, spread) => Math.exp(-(((value-center)/spread)**2));
const up = new Vector3(0, 1, 0);
const validSize = value => Number.isFinite(value) && value > .00001;

export function bodyFrame(across, vertical) {
  const x = across.clone().normalize(), z = x.clone().cross(vertical).normalize();
  return z.lengthSq() > .5 ? {x, y:z.clone().cross(x).normalize(), z} : null;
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

export function spineSection(level, shoulder, collar, waist, chest, pelvis, span, hips, girdles, detailed=true) {
  const t = clamp((level-.15)/.85,0,1), rotation = smoothstep(t,.15,.92);
  const frame = bodyFrame(chest.x.clone().lerp(pelvis.x,rotation),
    chest.y.clone().lerp(pelvis.y,rotation)) || chest;
  const center = level < .15 ? collar.clone().lerp(shoulder,level/.15) : shoulder.clone().lerp(waist,t);
  center.addScaledVector(frame.z,span * (.018*bell(t,.68,.19) - .025*bell(t,.31,.24)) * Math.sin(Math.PI*t));
  const across = frame.x.clone().multiplyScalar(lerp(1,clamp(hips/(span*.74),.76,1.24),rotation));
  const section = {center, across, axis:frame.z};
  if (level > .58 || !detailed) return section;
  const delta = new Vector3();
  section.warp = (x,z) => {
    const g = girdles[Number(x<0)], side = Math.sign(x);
    const lateral = smoothstep(Math.abs(x),.10,.44);
    const shoulderCap = lateral*bell(level,.19,.14), back = smoothstep(-z,.012,.15);
    const blade = back*bell(Math.abs(x),.29,.17)*bell(level,.32,.17);
    return delta.copy(frame.y).multiplyScalar(span*(.039*g.lift*shoulderCap + .025*g.lift*blade))
      .addScaledVector(frame.z,span*(.042*g.reach*shoulderCap - .026*g.lift*blade))
      .addScaledVector(frame.x,span*side*((.022*g.reach+.014*g.lift)*blade-.019*g.cross*shoulderCap));
  };
  return section;
}

export function cervicalCurve(root, skull, chest, head, span, restRatio) {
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
  return {neutral, at(t) {
    const u=1-t;
    const center = root.clone().multiplyScalar(u**3).addScaledVector(c1,3*u*u*t)
      .addScaledVector(c2,3*u*t*t).addScaledVector(end,t**3);
    const tangent = c1.clone().sub(root).multiplyScalar(u*u)
      .addScaledVector(c2.clone().sub(c1),2*u*t).addScaledVector(end.clone().sub(c2),t*t).normalize();
    const hint=chest.x.clone().applyAxisAngle(chest.y,twist*(.16*t+.84*t*t));
    const basis=bodyFrame(hint,tangent) || chest, delta=new Vector3();
    return {center,tangent,across:basis.x,axis:basis.z,warp(x,z) {
      const side = Math.sign(x), front = smoothstep(z,-.025,.055);
      const scm = bell(Math.abs(x), lerp(.045,.100,t), .029) * Math.sin(Math.PI*t) * front;
      const tension = .006+.014*Math.max(0,-side*Math.sin(twist));
      const jaw = smoothstep(t,.64,1) * front, trap = (1-front)*(1-t)**2;
      return delta.copy(basis.z).multiplyScalar(span*(scm*tension+.016*jaw-.012*trap))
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
      const lateralShift=controls.elbow ? controls.elbow.carry*(nx*controls.elbow.axis.dot(across)+nz*controls.elbow.axis.dot(axis)) : 0;
      bulge=belly*(.013*biceps*(1+.24*Math.cos(twist))+.005*epicondyle-.005*triceps)
        +joint*(.006*epicondyle+.009*triceps*flex+.012*lateralShift)
        +proximal*(.004*radial+.005*grip*Math.max(0,bend)+.003*(1-grip)*triceps)
        +tendons*(.005*ulna+.003*radial+.002*grip*Math.cos(4*Math.atan2(nx,nz)))*cuffFade;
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
