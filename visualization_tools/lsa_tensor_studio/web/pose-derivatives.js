import {MathUtils, Vector3} from './vendor/three/three.module.min.js';
import {LANDMARK_COUNT, FACE_START, HAND_STARTS, nativeDepth, observedXY} from './manus-estudio/h553-observations.js';
import {createAnthropometry} from './anthropometry.js';
import {createHandReconstructor} from './hand-reconstruction.js';

function localVector(value) {
  return Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(Number.isFinite)
    ? new Vector3(value[0], -value[1], -value[2]) : null;
}

function metricScale(world, frame, offset, pairs, aspect) {
  const ratios = [];
  for (const [i, j] of pairs) {
    const a = world?.[i], b = world?.[j];
    const u = observedXY(frame, offset+i), v = observedXY(frame, offset+j);
    if (!a?.every(Number.isFinite) || !b?.every(Number.isFinite) || !u?.every(Number.isFinite) || !v?.every(Number.isFinite)) continue;
    const projected = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (projected < 0.25 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) || projected < .0001) continue;
    ratios.push(Math.hypot((u[0] - v[0]) * aspect, u[1] - v[1]) / projected);
  }
  ratios.sort((a, b) => a - b);
  return ratios.length ? ratios[Math.floor(ratios.length / 2)] : 0;
}

export function projectFrame(frame, mode) {
  const positions = Array(LANDMARK_COUNT).fill(null);
  if (!frame || !frame.xy) return {positions, local: false};
  const world = frame.world || {};
  if (mode !== 'avatar' && mode !== 'face') {
    const hand = mode === 'left' ? 0 : 1;
    const values = mode === 'pose' ? world.pose : world.hands?.[hand];
    const offset = mode === 'pose' ? 0 : HAND_STARTS[hand];
    for (let i = 0; i < (values?.length || 0); i++) {
      if (observedXY(frame,offset+i)) positions[offset + i] = localVector(values[i]);
    }
    if(mode==='pose' && !positions.some(Boolean)){
      const projected=projectFrame(frame,'avatar').positions;
      return {positions:projected.map((p,i)=>i<FACE_START?p:null),local:false};
    }
    return {positions, local: true};
  }
  const width = frame.width || 1;
  const height = frame.height || 1;
  const sar = Number.isFinite(frame.sample_aspect_num) && frame.sample_aspect_den > 0
    ? frame.sample_aspect_num / frame.sample_aspect_den : 1;
  const aspect = (width * sar) / height;
  const roi = frame.roi;
  const depthScale = Array.isArray(roi) && roi[2] > roi[0] ? ((roi[2] - roi[0]) * sar) / height : aspect;
  const rawZ = index => nativeDepth(frame, index);
  const anchorZ = (indices, otherwise = 0) => {
    const valid = indices.filter(index => observedXY(frame,index)).map(rawZ).filter(Number.isFinite);
    return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : otherwise;
  };
  const bodyDepth = anchorZ([11, 12]);
  const faceDepth = anchorZ([FACE_START + 234, FACE_START + 454], anchorZ([FACE_START + 1]));
  const handDepth = HAND_STARTS.map(start => anchorZ([start]));
  const hasBodyPoint = index => observedXY(frame,index);
  const poseScale = metricScale(world.pose, frame, 0, [[11, 12], [11, 13], [12, 14]], aspect);
  const shoulderZ = [11, 12].filter(hasBodyPoint).map(i => world.pose?.[i]?.[2]).filter(Number.isFinite);
  const metricOrigin = shoulderZ.reduce((a, b) => a + b, 0) / shoulderZ.length;
  const bodyOffset = index => {
    const depth = world.pose?.[index]?.[2];
    if (poseScale > 0 && Number.isFinite(depth) && Number.isFinite(metricOrigin)) return (metricOrigin - depth) * poseScale;
    const native = rawZ(index);
    return Number.isFinite(native) ? (bodyDepth - native) * depthScale * .42 : 0;
  };
  const handOffsets = [15, 16].map(index => hasBodyPoint(index) ? bodyOffset(index) : 0.04);
  const handScales = HAND_STARTS.map((start, side) => metricScale(world.hands?.[side], frame, start,
    [[0, 5], [0, 9], [0, 17], [5, 17]], aspect));
  const earDepths = [7, 8].filter(hasBodyPoint).map(bodyOffset);
  const breadth = hasBodyPoint(11) && hasBodyPoint(12) ? Math.hypot(
    (frame.xy[11][0] - frame.xy[12][0]) * aspect, frame.xy[11][1] - frame.xy[12][1], bodyOffset(11) - bodyOffset(12)) : 0;
  const faceOffset = breadth ? MathUtils.clamp(earDepths.length ? earDepths.reduce((a,b)=>a+b,0)/earDepths.length : 0,
    -breadth * .22, breadth * .19) : 0;
  function handOffset(index) {
    const side = Number(index >= HAND_STARTS[1]);
    const local = world.hands?.[side];
    const handZ = local?.[index - HAND_STARTS[side]]?.[2], wristZ = local?.[0]?.[2];
    if (handScales[side] && Number.isFinite(handZ) && Number.isFinite(wristZ)) {
      return handOffsets[side] + (wristZ - handZ) * handScales[side];
    }
    const native = rawZ(index);
    return handOffsets[side] + (Number.isFinite(native) ? (handDepth[side] - native) * depthScale : 0);
  }
  const start = mode === 'face' ? FACE_START : 0;
  const end = mode === 'face' ? HAND_STARTS[0] : LANDMARK_COUNT;
  for (let index = start; index < end; index++) {
    const xy = observedXY(frame, index);
    if (!xy) continue;
    let z;
    if (index < FACE_START) z = bodyOffset(index);
    else if (index >= HAND_STARTS[0]) z = handOffset(index);
    else {
      const native = rawZ(index);
      z = faceOffset + (Number.isFinite(native) ? MathUtils.clamp((faceDepth-native)*depthScale*.8, -.19, .19) : 0);
    }
    positions[index] = new Vector3((xy[0] - 0.5) * aspect, 0.5 - xy[1], z);
  }
  return {positions, local: false};
}

export function createPoseDerivatives() {
  const measurements=createAnthropometry(), solver=createHandReconstructor();
  let prior=null, lastFrame=null, lastResult=null, segment;
  let preparedSource, preparedInput, preparedFrame;
  function reset() {
    solver.reset(); measurements.reset(); prior=null;lastFrame=null;lastResult=null;segment=undefined;
    preparedSource=undefined; preparedInput=null; preparedFrame=null;
  }
  function update(frame,positions,adjustProfile) {
    if(frame===lastFrame) return lastResult;
    if(frame.segment_id!==segment || frame.timestamp_us<lastFrame?.timestamp_us)reset();
    segment=frame.segment_id;
    const measured=frame.anthropometry || measurements.update(frame,positions);
    const anthropometry=adjustProfile?adjustProfile(measured):measured;
    const input=anthropometry?{...frame,anthropometry}:frame;
    const hands=solver.update(input,positions);
    const dt=(frame.timestamp_us-(lastFrame?.timestamp_us??frame.timestamp_us))/1e6;
    const result=hands.map((hand,side)=>{
      if(!hand)return null;
      const previous=prior?.[side];
      const activity=[4,8,12,16,20].map(tip=>{
        const a=hand.points[tip], b=previous?.points[tip];
        if(!a || !b || !(dt>0 && dt<.25))return 0;
        return Math.min(1,Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])/(dt*Math.max(.001,hand.width)*4));
      });
      return {...hand,sections:anthropometry?.hands?.[side]?.sections,activity};
    });
    prior=result;lastFrame=frame;
    lastResult={schema:'lsa-avatar-derivative/2',units:'scene_image_heights',anthropometry,hands:result};
    return lastResult;
  }
  // One result per observation for both renderers. Never attach derived data
  // to the input used by the RGB inspector or the training exporter.
  function prepare(frame, source, adjustProfile) {
    if (!frame || source !== preparedSource) reset();
    if (!frame) return null;
    if (frame === preparedInput || frame === preparedFrame) return preparedFrame;
    const derivative = frame.avatar_derivative ?? update(frame, projectFrame(frame, 'avatar').positions, adjustProfile);
    preparedSource = source;
    preparedInput = frame;
    preparedFrame = frame.avatar_derivative && frame.anthropometry === derivative.anthropometry
      ? frame : {...frame, avatar_derivative: derivative, anthropometry: derivative.anthropometry};
    return preparedFrame;
  }
  return {update, prepare, reset};
}
