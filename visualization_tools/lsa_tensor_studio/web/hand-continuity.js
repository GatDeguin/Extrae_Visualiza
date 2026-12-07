import {MathUtils, Quaternion, Vector3} from './vendor/three/three.module.min.js';
import {HAND_STARTS} from './manus-estudio/h553-observations.js';
import {palmBasis} from './hand-kinematics.js';

const PALM = [0,5,9,17];
const ARM_ANCHORS = ['wrist','elbow','shoulder'];
const RESUME_US = 180_000;
const IDENTITY = new Quaternion();
const UNSUPPORTED = Object.freeze(Array(21).fill(false));
// MANUS bind landmarks in radial / distal / dorsal axes, in palm widths.
// Both GLBs have the same landmarks after mirroring. Use these before loading the skin.
const MANUS_REST = [
  [0,0,0],
  [.287351,.379694,-.255898], [.702976,.901943,-.430791], [1.029059,1.397951,-.689325], [1.312112,1.734106,-.862535],
  [.367183,1.656002,-.104657], [.513593,2.220328,-.050474], [.595682,2.660285,-.228114], [.662671,2.988825,-.482416],
  [0,1.667196,0], [-.058530,2.353922,-.053852], [-.077650,2.819134,-.230441], [-.113971,3.092534,-.459688],
  [-.335765,1.558248,-.025216], [-.474526,2.158810,-.035691], [-.571835,2.549218,-.178698], [-.683823,2.874434,-.411824],
  [-.632817,1.409834,-.104657], [-.809130,1.885644,-.142355], [-.891253,2.120151,-.264526], [-.994595,2.337642,-.449467],
];
const SCENE_UP = new Vector3(0,1,0);
const SCENE_FRONT = new Vector3(0,0,1);

function armSample(points, side) {
  const wrist = points[15+side];
  const elbow = points[13+side];
  const shoulder = points[11+side];
  const axis = wrist && elbow && wrist.clone().sub(elbow).normalize();
  return {wrist, elbow, shoulder, axis:axis?.lengthSq()>.99 ? axis : null};
}

function restingHand(arm, observations, side, span) {
  if (!arm.axis || !span || span<.001) return null;
  const reach = arm.elbow.distanceTo(arm.wrist);
  if (reach<.10*span) return null;
  const along = arm.axis, sign = side ? -1 : 1;
  const outward = arm.shoulder.clone().sub(observations[12-side]).divideScalar(span);
  const dorsal = outward.clone().addScaledVector(along,-outward.dot(along));
  if (dorsal.lengthSq()<.04) {
    const reference = Math.abs(along.z)<.9 ? SCENE_FRONT : SCENE_UP;
    dorsal.copy(reference).addScaledVector(along,-reference.dot(along));
  }
  dorsal.normalize();
  const radial = along.clone().cross(dorsal).multiplyScalar(sign);
  const width = MathUtils.clamp(.255*reach,.13*span,.195*span);
  return MANUS_REST.map(([x,y,z])=>arm.wrist.clone()
    .addScaledVector(radial,x*width).addScaledVector(along,y*width).addScaledVector(dorsal,z*width));
}

function turnRest(shape, target, limit) {
  if (!target) return shape;
  const current = palmBasis(shape), desired = palmBasis(target);
  const rotation = current.clone().rotateTowards(desired,limit).multiply(current.invert());
  const wrist = shape[0];
  return shape.map(point=>point.clone().sub(wrist).applyQuaternion(rotation).add(wrist));
}

function carry(shape, previous, current, offsets, distanceLimit, turnLimit) {
  const key = ARM_ANCHORS.find(point=>offsets?.[point] && current[point]);
  const anchor = shape[0].clone();
  if (key) {
    const target = current[key].clone().add(offsets[key]);
    anchor.add(target.sub(anchor).clampLength(0,distanceLimit));
  }
  const rotation = previous?.axis && current.axis
    ? new Quaternion().setFromUnitVectors(previous.axis,current.axis) : IDENTITY;
  if (rotation !== IDENTITY && rotation.angleTo(IDENTITY)>turnLimit) {
    rotation.rotateTowards(IDENTITY,rotation.angleTo(IDENTITY)-turnLimit);
  }
  return shape.map(point=>point?.clone().sub(shape[0]).applyQuaternion(rotation).add(anchor) ?? null);
}

function fillDigits(shape, previous) {
  if (shape.every(Boolean) || !previous) return shape;
  const oldBasis = palmBasis(previous), nextBasis = palmBasis(shape);
  if (!oldBasis || !nextBasis) return shape;
  const rotation = nextBasis.multiply(oldBasis.invert());
  const filled = shape.slice();
  for (let root=1;root<21;root+=4) {
    let hinge=0;
    for (let i=root;i<root+4;i++) {
      if (shape[i] && previous[i]) hinge=i;
      else if (!shape[i] && previous[i]) {
        filled[i]=previous[i].clone().sub(previous[hinge]).applyQuaternion(rotation).add(shape[hinge]);
      }
    }
  }
  return filled;
}

function resumeWrist(from, onto, fraction) {
  if (fraction>=1) return onto;
  const eased = MathUtils.smoothstep(fraction,0,1);
  const wrist = from[0].clone().lerp(onto[0],eased);
  const observedOffset = wrist.clone().sub(onto[0]);
  const heldOffset = wrist.sub(from[0]);
  // Smooth the recovered hand's placement. Its newly supported articulation
  // belongs to the current sample and should be visible immediately.
  return onto.map((point,index)=>point?.clone().add(observedOffset)
    ?? from[index]?.clone().add(heldOffset) ?? null);
}

function contactLandmarkSupport(shape,observations,offset,inferred) {
  const observed=i=>Boolean(observations[offset+i]) && !inferred?.[i];
  return shape.some((point,i)=>point && !observed(i)) ? shape.map((_,i)=>observed(i)) : null;
}

/** Visual continuity only. Return the original points while both hands are tracked. */
export function createHandContinuity() {
  const tracks = [null,null];
  let clock = null;
  let cached;
  function reset() {
    tracks.fill(null);
    clock = null;
    cached = undefined;
  }
  return {
    reset,
    update(frame, positions, observations, motion) {
      if (!frame || !Number.isFinite(frame.timestamp_us)) {
        reset();
        const contactSupport=HAND_STARTS.map((offset,side)=>
          contactLandmarkSupport(positions.slice(offset,offset+21),observations,offset,motion[side]?.inferred));
        return {positions,motion,status:['absent','absent'],contactSupport};
      }
      const time = frame.timestamp_us;
      const slot = frame.index ?? frame.frame_index;
      const source = frame.segment_id;
      const sourceTime = frame.source_timestamp_us ?? time;
      const sameSample = clock?.sourceTime===sourceTime && clock.slot===slot;
      if (clock && (source!==clock.source || time<clock.time && !sameSample ||
          !frame.playbackOnly && Number.isFinite(slot-clock.slot) && Math.abs(slot-clock.slot)>1)) reset();
      if (clock?.time===time && clock.slot===slot && cached) return cached;
      const interval = clock ? MathUtils.clamp((time-clock.time)/1e6,1/60,.15) : 0;
      clock = {time,slot,source,sourceTime};
      const span = observations[11]?.distanceTo(observations[12] ?? observations[11]);
      const armTravel = Math.max(.12,span || 0)*interval*4;
      let visual;
      const status = ['absent','absent'];
      const handMotion = [...motion];
      const contactSupport = [null,null];
      for (const [side, offset] of HAND_STARTS.entries()) {
        const sample = positions.slice(offset,offset+21);
        const supported = PALM.every(i=>observations[offset+i] && sample[i]) && palmBasis(sample);
        const arm = armSample(observations,side);
        const previous = tracks[side];
        const carried = previous && carry(previous.shape,previous.neutral ? null : previous.arm,
          arm,previous.offsets,armTravel,6*interval);
        let shape = sample;
        let recovery = null;
        if (!supported && previous && !previous.neutral) {
          shape = carried;
          status[side] = 'held';
        } else if (supported) {
          shape = fillDigits(sample,previous?.neutral ? null : carried);
          status[side] = shape.some((point,i)=>point && !sample[i]) ? 'partial' : 'tracked';
          if (previous?.held) recovery = {start:time,shape:previous.shape};
          else if (previous?.recovery) {
            recovery = {...previous.recovery,
              shape:carry(previous.recovery.shape,previous.arm,arm,previous.offsets,armTravel,6*interval)};
          }
          if (recovery && time-recovery.start<RESUME_US) {
            shape = resumeWrist(recovery.shape,shape,(time-recovery.start)/RESUME_US);
            status[side] = 'recovering';
          } else recovery = null;
        } else if (arm.elbow && sample.every(point=>!point) &&
            !observations.slice(offset,offset+21).some(Boolean)) {
          const target = restingHand(arm,observations,side,span);
          const rest = carried ? turnRest(carried,target,6*interval) : target;
          if (rest) {
            shape = rest;
            status[side] = 'neutral';
          }
        }
        if (shape[0] && status[side]!=='absent') {
          const dimensions = status[side]==='tracked' ? motion[side] : previous?.dimensions ?? motion[side];
          const offsets = previous?.neutral && supported ? {} : {...previous?.offsets};
          for (const key of ARM_ANCHORS) {
            if (arm[key] && (status[side]==='tracked' || !offsets[key])) {
              offsets[key] = shape[0].clone().sub(arm[key]);
            }
          }
          tracks[side] = {shape,arm,held:status[side]==='held',neutral:status[side]==='neutral',recovery,dimensions,offsets};
        }
        if (['held','recovering','partial','neutral'].includes(status[side])) {
          visual ??= positions.slice();
          for (let i=0;i<21;i++) visual[offset+i] = shape[i];
          const dimensions = tracks[side]?.dimensions;
          // Keep the fitted proportions, without claiming contact on an unobserved surface.
          handMotion[side] = dimensions ? {...dimensions,contacts:[],pressure:[0,0,0,0,0],inferred:[]} : null;
        }
        // A rendered joint may be held, blended back to the wrist, or reconstructed.
        // Those rails can be moved for clearance without treating them as measurements.
        if (['held','recovering','neutral'].includes(status[side])) {
          contactSupport[side] = UNSUPPORTED;
        } else {
          contactSupport[side] = contactLandmarkSupport(shape,observations,offset,motion[side]?.inferred);
        }
      }
      return cached = {positions:visual ?? positions,motion:visual ? handMotion : motion,status,contactSupport};
    },
  };
}
