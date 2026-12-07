import {MathUtils, Vector3} from './vendor/three/three.module.min.js';
import {facialJaw} from './manus-estudio/face-projection.js';
import {AXIS_Y, axisFrame, midpoint} from './body-anatomy.js';
import {FACE_START, HAND_STARTS, nativeDepth, observedXY} from './manus-estudio/h553-observations.js';

const {clamp, lerp, smoothstep}=MathUtils;
const sides = [
  {cheek:[425,411,427,266,371], fold:[436,426,391], alar:327, corner:291,
    medial:336, lateral:300, lid:386, foreheadInner:[9,337,285], foreheadOuter:[299,333,298]},
  {cheek:[205,187,207,36,142], fold:[216,206,165], alar:98, corner:61,
    medial:107, lateral:70, lid:159, foreheadInner:[9,108,55], foreheadOuter:[69,104,68]},
];
const upperLip = [37,0,267,39,269], lowerLip = [84,17,314,181,405];

const FACE_END = HAND_STARTS[0];
const HOLD_US = 120_000;
const FACE_ANCHORS = [10, 33, 152, 234, 263, 454].map(slot => FACE_START + slot);

function earLine(frame) {
  const left = observedXY(frame, 7), right = observedXY(frame, 8);
  if (!left || !right) return null;
  const {width, height, sample_aspect_num: num, sample_aspect_den: den} = frame;
  const aspect = width / height * ((num > 0 && den > 0) ? num / den : 1);
  const x = (right[0] - left[0]) * aspect, y = left[1] - right[1];
  const span = Math.hypot(x, y);
  if (!(span > .00001) || !Number.isFinite(span)) return null;
  return {span, x: ((left[0] + right[0]) * .5 - .5) * aspect,
    y: .5 - (left[1] + right[1]) * .5, angle: Math.atan2(y, x)};
}

function keepPose(previous, current, positions) {
  const origin = previous.ears;
  const ratio = current.span / origin.span;
  const angle = Math.atan2(Math.sin(current.angle - origin.angle), Math.cos(current.angle - origin.angle));
  const travel = Math.hypot(current.x - origin.x, current.y - origin.y);
  if (ratio < .72 || ratio > 1.30 || Math.abs(angle) > .45 || travel > origin.span * .45) return null;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const result = positions.slice();
  for (let slot = FACE_START; slot < FACE_END; slot++) {
    const point = previous.positions[slot];
    if (!point) continue;
    const x = point.x - origin.x, y = point.y - origin.y;
    result[slot] = point.clone().set(current.x + cos * x - sin * y, current.y + sin * x + cos * y, point.z);
  }
  return result;
}

function sameProjection(a, b) {
  return a.width === b.width && a.height === b.height && a.sample_aspect_num === b.sample_aspect_num
    && a.sample_aspect_den === b.sample_aspect_den && (a.roi === b.roi ||
      Array.isArray(a.roi) && Array.isArray(b.roi) && a.roi.length === b.roi.length && a.roi.every((v, i) => v === b.roi[i]));
}

/** Place the authored neutral face using the body landmarks that are still visible. */
export function createNeutralFace(canonical) {
  const templeLeft = new Vector3().fromArray(canonical[454]);
  const templeRight = new Vector3().fromArray(canonical[234]);
  const origin = midpoint(templeLeft, templeRight);
  const width = templeLeft.distanceTo(templeRight);
  const offsets = canonical.map(point => new Vector3().fromArray(point).sub(origin).divideScalar(width));
  return positions => {
    const earLeft = positions[7], earRight = positions[8];
    const shoulderLeft = positions[11], shoulderRight = positions[12];
    const ears = midpoint(earLeft, earRight), shoulders = midpoint(shoulderLeft, shoulderRight);
    const shoulderWidth = shoulders ? shoulderLeft.distanceTo(shoulderRight) : 0;
    const earWidth = ears ? earLeft.distanceTo(earRight) : 0;
    const scale = earWidth > 1e-5
      ? shoulderWidth ? clamp(earWidth, shoulderWidth*.25, shoulderWidth*.62) : earWidth
      : shoulderWidth*.43;
    if (!(scale > 1e-5)) return null;

    const up = ears && shoulders ? ears.clone().sub(shoulders) : AXIS_Y;
    const vertical = up.y > scale*.12 ? up : AXIS_Y;
    const axes = (earWidth > shoulderWidth*.17 && axisFrame(earLeft, earRight, vertical))
      || axisFrame(shoulderLeft, shoulderRight, vertical);
    if (!axes) return null;
    const transform = ({x,y,z}) => axes.x.clone().multiplyScalar(x*scale)
      .addScaledVector(axes.y,y*scale).addScaledVector(axes.z,z*scale);
    const nose = positions[0];
    const center = ears ?? (nose ? nose.clone().sub(transform(offsets[1])) :
      earLeft ? earLeft.clone().sub(transform(offsets[454])) :
      earRight ? earRight.clone().sub(transform(offsets[234])) :
      shoulders.clone().addScaledVector(axes.y,shoulderWidth*.53));
    const estimated = positions.slice();
    for (let index = FACE_START; index < FACE_END; index++) {
      const point = offsets[index-FACE_START];
      estimated[index] = point ? transform(point).add(center) : null;
    }
    return estimated;
  };
}

/** Hold a previously observed face for rendering during one brief tracking loss. */
export function createFaceContinuity(neutralFace) {
  let lastFrame = null, measured = null;
  function reset() {
    lastFrame = measured = null;
  }
  function remember(frame, positions) {
    const ears = earLine(frame);
    measured = ears ? {positions, ears, time:frame.timestamp_us, expression:frame.face_expression} : null;
  }
  function unobserved(frame, positions) {
    const estimated = frame && neutralFace?.(positions);
    return estimated ? {positions:estimated, capture:{timestamp_us:frame.timestamp_us,segment_id:frame.segment_id},
      held:false, neutral:true} : {positions, capture:frame, held:false};
  }
  return {
    reset,
    update(frame, positions, reference, referencePositions) {
      if (!frame || !Number.isSafeInteger(frame.timestamp_us) || frame.time_valid === false) {
        reset();
        return FACE_ANCHORS.every(slot => positions[slot]) ? {positions, capture:frame, held:false}
          : unobserved(frame, positions);
      }
      const time = frame.timestamp_us;
      const slot = frame.index ?? frame.frame_index;
      const sameSlot = Number.isSafeInteger(slot) && slot === (lastFrame?.index ?? lastFrame?.frame_index);
      if (lastFrame && (frame.segment_id !== lastFrame.segment_id || !sameProjection(lastFrame, frame)
          || !sameSlot && (time <= lastFrame.timestamp_us || !frame.playbackOnly))) reset();
      lastFrame = frame;
      // A source pose can be committed between two display refreshes.
      if (frame.interpolated && referencePositions && reference?.time_valid && !reference.interpolated
        && reference.segment_id === frame.segment_id && sameProjection(reference, frame)
        && (reference.index ?? reference.frame_index) === slot
        && reference.timestamp_us === frame.source_timestamp_us && reference.timestamp_us < time
        && (!measured || reference.timestamp_us > measured.time)
        && FACE_ANCHORS.every(slot => referencePositions[slot])) remember(reference, referencePositions);
      if (FACE_ANCHORS.every(slot => positions[slot])) {
        if (!frame.interpolated) remember(frame, positions);
        return {positions, capture: frame, held: false};
      }
      for (let slot = FACE_START; slot < FACE_END; slot++) {
        if (positions[slot]) return unobserved(frame, positions);
      }
      if (measured && time > measured.time && time - measured.time <= HOLD_US && (frame.playbackOnly || sameSlot)) {
        const ears = earLine(frame);
        const held = ears && keepPose(measured, ears, positions);
        if (held) return {positions: held,
          capture: {timestamp_us: time, segment_id: frame.segment_id, face_expression: measured.expression}, held: true};
      }
      return unobserved(frame, positions);
    },
  };
}

export function headEnvelope(face, frame, width, fallbackHeight, poseEars=[]) {
  const temples=face[454].clone().lerp(face[234],.5);
  const crown=face[10], noseBase=face[2];
  const height=noseBase ? clamp(crown.clone().sub(noseBase).dot(frame.y)*1.62,width*.92,width*1.61) : fallbackHeight;
  const center=crown.clone().addScaledVector(frame.y,-height*.50);
  center.addScaledVector(frame.x,temples.clone().sub(center).dot(frame.x));
  const ears=[face[454],face[234]].map((temple,i)=>{
    const sign=i===0 ? 1 : -1;
    const base=temple.clone().addScaledVector(frame.z,-width*.155)
      .addScaledVector(frame.x,sign*width*.013).addScaledVector(frame.y,-height*.015);
    const ear=poseEars[i];
    if (!ear) return base;
    const offset=ear.clone().sub(base);
    return base.addScaledVector(frame.z,clamp(offset.dot(frame.z),-width*.14,width*.14)*.40)
      .addScaledVector(frame.y,clamp(offset.dot(frame.y),-height*.07,height*.07)*.35);
  });
  const earCenter=ears[0].clone().lerp(ears[1],.5);
  const bridge=face[168] || face[1];
  const profile=bridge ? clamp(bridge.clone().sub(earCenter).dot(frame.z)/width,.22,.78) : .45;
  const radii=new Vector3(width*.518,height*.574,width*(.56+.064*smoothstep(profile,.24,.72)));
  const scalpCenter=center.addScaledVector(frame.z,-width*(.425+.035*smoothstep(profile,.24,.72)))
    .addScaledVector(frame.y,height*.065);
  return {scalpCenter,radii,ears,height,skullBase:earCenter.clone().addScaledVector(frame.y,-height*.074)};
}

// Retain all facial observations for inspection. Only the shaded mesh receives
// soft tissue corrections, driven independently by jaw, lips and both brows.
export function facialTissue(observed, frame, width, expression=null) {
  if (!frame || !(width>1e-5)) return {face:observed};
  const face=observed.slice(), nose=face[2], chin=face[152];
  function move(i, axis, amount) {
    if (face[i] && amount) face[i]=face[i].clone().addScaledVector(axis,amount*width);
  }
  const vertical=(a,b)=>a && b ? a.clone().sub(b).dot(frame.y)/width : 0;
  const depth=(a,b)=>a && b ? a.clone().sub(b).dot(frame.z)/width : 0;
  const signal=(name,estimate)=>Number.isFinite(expression?.[name]) ? clamp(expression[name],0,1) : estimate;
  const {jaw,hinge,advance}=facialJaw(observed,frame,width,expression);
  // The captured chin supplies translation in the image plane. The condylar
  // hinge supplies a small bounded depth correction to the inferior mandible.
  if (hinge && chin) {
    for (let i=0;i<468;i++) move(i,frame.z,advance(observed[i]));
  }
  const lipWidth=face[61] && face[291] ? face[61].distanceTo(face[291])/width : .37;
  const pucker=signal('mouthPucker',clamp((.37-lipWidth)*2.8 + 1.6*depth(face[0],face[61]),0,1));
  for(const i of [...upperLip,...lowerLip]) move(i,frame.z,.012*pucker);
  for(const [side,s] of sides.entries()) {
    const suffix=side===0 ? 'Left' : 'Right';
    const cheek=observed[s.cheek[0]], ala=observed[s.alar], corner=observed[s.corner];
    if (cheek && ala && corner) {
      const localPuff=clamp(depth(cheek,ala)*2.5+.16,-.33,.60);
      const puff=.50*localPuff+.50*signal('cheekPuff',localPuff);
      const lift=signal('mouthUpperUp'+suffix,clamp(.16-vertical(ala,corner),-.08,.14)*4);
      s.cheek.forEach((i,k)=>move(i,frame.z,(.015*puff+.007*lift)*(1-.12*k)));
      s.fold.forEach((i,k)=>move(i,frame.z,-.013*Math.max(0,lift)*(1-.16*k)));
      move(s.alar,frame.z,.004*puff);
    }
    if (observed[s.medial] && observed[s.lateral] && observed[s.lid]) {
      const browDown=signal('browDown'+suffix,0);
      const inner=signal('browInnerUp',clamp((vertical(observed[s.medial],observed[s.lid])-.105)*5,-.45,.65))-browDown*.55;
      const outer=signal('browOuterUp'+suffix,clamp((vertical(observed[s.lateral],observed[s.lid])-.115)*5,-.45,.65))-browDown*.30;
      s.foreheadInner.forEach((i,k)=>move(i,frame.z,(k===0 ? -.008 : .012)*(-inner)));
      s.foreheadOuter.forEach((i,k)=>move(i,frame.z,.009*outer*(k===1?-1:1)));
    }
  }
  return {face,jaw,pucker,hinge,maxilla:nose,mandible:face[152]};
}

// Sagitta relative to the canthal plane. The same calibrated globe supports
// the sclera and the moving lid margins, independently of the measured iris.
export function globeDepth(opening, point) {
  const delta=point.clone().sub(opening.center), x=delta.dot(opening.horizontal)/opening.width;
  const y=delta.dot(opening.vertical)/opening.width;
  const r=opening.globeRadius || .56;
  return opening.width*Math.max(0,Math.sqrt(Math.max(0,r*r-x*x-y*y))-Math.sqrt(r*r-.25))*.28;
}

export function eyeSample(memory, iris, clock, segment, showIris) {
  const sequential=memory.segment===segment && Number.isFinite(clock) && clock>=memory.time && clock-memory.time<180000;
  if (!sequential) {memory.gaze=null;memory.radius=.56;memory.seen=-Infinity;}
  if (iris) {
    const radius=clamp(iris[2]*2.8,.51,.66);
    if (!memory.gaze || !sequential) memory.radius=radius;
    else if(clock!==memory.time) memory.radius=lerp(memory.radius,radius,.18);
    memory.gaze=iris;memory.seen=clock;
  }
  memory.time=clock;memory.segment=segment;
  return {radius:memory.radius,gaze:showIris && (iris || (sequential && clock-memory.seen<=70000 && memory.gaze)) || null};
}

export function dentalArc(mouth, column, tissue, headWidth, lower=false) {
  const anchor=lower ? tissue.mandible : tissue.maxilla;
  if (!anchor || column.taper<.56 || !headWidth || column.height<=headWidth*.009) return null;
  const wide=smoothstep(mouth.width/headWidth,.25,.39);
  const opened=smoothstep(mouth.aperture,lower ? .24 : .075,lower ? .55 : .34);
  const coverage=wide*opened*smoothstep(column.taper,.56,.97);
  if (coverage<.015) return null;
  // Tooth positions follow their bony anchors. Each visible band is clipped by
  // the current opening, so a lip advancing across it does not move the teeth.
  const height=(p)=>p.clone().sub(mouth.center).dot(mouth.vertical);
  const upper=height(column.upper), bottom=height(column.lower);
  const gum=height(anchor)+(lower ? .19 : -.155)*headWidth;
  const edge=gum+(lower ? .04 : -.045)*headWidth;
  const lo=Math.max(bottom,Math.min(edge,gum)), hi=Math.min(upper,Math.max(edge,gum));
  if (hi-lo<headWidth*.001) return null;
  return {lo:lerp(hi,lo,coverage),hi};
}

// Depth of the front-facing skin at the original camera XY. Using the
// renderer's triangles preserves holes and the silhouette of the observation.
function faceSurface(face, triangles) {
  const facets=[];
  for (const [i,j,k] of triangles) {
    const a=face[i],b=face[j],c=face[k];
    if (!a || !b || !c) continue;
    const ux=b.x-a.x,uy=b.y-a.y,vx=c.x-a.x,vy=c.y-a.y;
    const det=ux*vy-uy*vx;
    if (Math.abs(det)<1e-10) continue;
    facets.push({a,ux,uy,vx,vy,uz:b.z-a.z,vz:c.z-a.z,det,
      minX:Math.min(a.x,b.x,c.x),maxX:Math.max(a.x,b.x,c.x),
      minY:Math.min(a.y,b.y,c.y),maxY:Math.max(a.y,b.y,c.y)});
  }
  return (x,y)=>{
    let front=-Infinity;
    for (const t of facets) {
      if (x<t.minX || x>t.maxX || y<t.minY || y>t.maxY) continue;
      const dx=x-t.a.x,dy=y-t.a.y;
      const u=(dx*t.vy-dy*t.vx)/t.det,v=(t.ux*dy-t.uy*dx)/t.det;
      if (u>=0 && v>=0 && u+v<=1) front=Math.max(front,t.a.z+u*t.uz+v*t.vz);
    }
    return front;
  };
}

// The cranium envelope is only a guard for occlusion. A sample clearly
// behind it is left alone even if it overlaps the facial skin in XY.
function posteriorDepth(orientation, center, radii) {
  const [x,y,z]=[orientation.x,orientation.y,orientation.z]
    .map((axis,i)=>axis.clone().divideScalar(radii.getComponent(i)));
  const a=x.z*x.z+y.z*y.z+z.z*z.z;
  return (px,py)=>{
    const dx=px-center.x,dy=py-center.y;
    const u=x.x*dx+x.y*dy,v=y.x*dx+y.y*dy,w=z.x*dx+z.y*dy;
    const b=u*x.z+v*y.z+w*z.z,c=u*u+v*v+w*w-1;
    const discriminant=b*b-a*c;
    return discriminant>0 ? center.z+(-b-Math.sqrt(discriminant))/a : Infinity;
  };
}

// Camera-facing footprint of a capsule section, in units of its radius.
const handPatchOffsets=[[0,0,1],[.6,0,.8],[-.6,0,.8],[0,.6,.8],[0,-.6,.8]];

export function createFaceClearance(triangles) {
  return (frame,points,arms,span)=>{
    if (!frame) return null;
    const anchors=[10,152,234,454,2,33,263].map(i=>points[FACE_START+i]);
    if (!anchors.every(Boolean)) return null;
    const [crown,chin,sideA,sideB,nose,eyeA,eyeB]=anchors;
    const width=sideA.distanceTo(sideB),height=crown.distanceTo(chin);
    if (!(width>.14*span && height>.14*span)) return null;
    const pad=.07*width;
    const left=Math.min(sideA.x,sideB.x)-pad,right=Math.max(sideA.x,sideB.x)+pad;
    const bottom=Math.min(chin.y,crown.y)-pad,top=Math.max(chin.y,crown.y)+pad;
    // A retained hand still draws skin. Apply the fixed face barrier to that
    // hand alone without making its estimated joints witnesses for arm contact.
    const candidates=arms.map(({segments,held})=>segments.filter(rail=>(rail.supported || held && rail.ta===1 && rail.tb===1)
      && rail.left<=right && rail.right>=left && rail.bottom<=top && rail.top>=bottom));
    if (!candidates.some(rails=>rails.length)) return null;

    const orientation=axisFrame(eyeB,eyeA,crown.clone().sub(nose));
    if (!(orientation?.z.z>.55)) return null;
    const face=points.slice(FACE_START,HAND_STARTS[0]);
    const skin=facialTissue(face,orientation,width,frame.face_expression).face;
    let maxZ=-Infinity;
    const observed=skin.map((point,i)=>{
      if (!point || !Number.isFinite(nativeDepth(frame,FACE_START+i))) return null;
      maxZ=Math.max(maxZ,point.z);
      return point;
    });
    const near=candidates.map(rails=>rails.filter(({a,b,radius})=>Math.min(a.z,b.z)<maxZ+radius));
    if (!near.some(rails=>rails.length)) return null;
    const {scalpCenter,radii}=headEnvelope(face,orientation,width,height,[points[7],points[8]]);
    const back=posteriorDepth(orientation,scalpCenter,radii);
    const front=faceSurface(observed,triangles);
    const gapAt=(x,y,z)=>{
      if (x<left || x>right || y<bottom || y>top || z<=back(x,y)+.008*span) return -Infinity;
      const gap=front(x,y)-z;
      return gap<.15*span ? gap : -Infinity;
    };
    return near.map(rails=>{
      const rows=[];
      for (const {a,b,ta,tb,radius} of rails) {
        const manual=ta===1 && tb===1;
        for (const t of [0,.25,.5,.75,1]) {
          const x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t,z=a.z+(b.z-a.z)*t;
          if (z>=maxZ+radius) continue;
          let required=0;
          if (manual) {
            // The skin can intersect even though the bone axis is already clear.
            for (const [dx,dy,dz] of handPatchOffsets) {
              required=Math.max(required,gapAt(x+dx*radius,y+dy*radius,z)+dz*radius);
            }
          } else {
            const penetration=gapAt(x,y,z);
            if (penetration>.003*span) required=penetration+.65*radius;
          }
          if (required>.003*span) rows.push([ta+(tb-ta)*t,required]);
        }
      }
      return rows;
    });
  };
}
