// Shared by the standalone MANUS project, the RGB inspector and the avatar.
export const LANDMARK_COUNT = 553;
export const FACE_START = 33;
export const HAND_STARTS = Object.freeze([511, 532]);

// Old projection inputs may lack a usability mask. When a mask is present,
// a finite placeholder behind a missing component is still unobserved.
export function observedXY(frame, slot) {
  if (frame.usable && !frame.usable[slot]) return null;
  const valid = frame.native_valid;
  if (valid && !(valid[slot]?.[0] && valid[slot]?.[1])) return null;
  const xy = frame.xy?.[slot];
  return Number.isFinite(xy?.[0]) && Number.isFinite(xy?.[1]) ? xy : null;
}

export function nativeDepth(frame, slot) {
  if (frame.native_valid && !frame.native_valid[slot]?.[2]) return null;
  return frame.native_xyz?.[slot]?.[2] ?? frame.z?.[slot];
}

export function sampleAspectRatio(frame) {
  const {sample_aspect_num, sample_aspect_den} = frame;
  return sample_aspect_num > 0 && sample_aspect_den > 0 ? sample_aspect_num / sample_aspect_den : 1;
}

// Scale metric vectors into the same image-height units as the frontal view.
export function metricScale(world, frame, offset, pairs, aspect) {
  const ratios = [];
  for (const [i, j] of pairs) {
    const a = world?.[i], b = world?.[j];
    const u = observedXY(frame, offset+i), v = observedXY(frame, offset+j);
    if (!a?.every(Number.isFinite) || !b?.every(Number.isFinite) || !u || !v) continue;
    const projected = Math.hypot(a[0]-b[0], a[1]-b[1]);
    if (projected < .25*Math.hypot(projected, a[2]-b[2]) || projected < .0001) continue;
    ratios.push(Math.hypot((u[0]-v[0])*aspect, u[1]-v[1]) / projected);
  }
  ratios.sort((a,b)=>a-b);
  return ratios.length ? ratios[Math.floor(ratios.length/2)] : 0;
}

export function projectedBodyDepth(frame, aspect, depthScale) {
  const world=frame.world?.pose;
  const scale=metricScale(world,frame,0,[[11,12],[11,13],[12,14]],aspect);
  const shoulders=[11,12].filter(i=>observedXY(frame,i));
  const average=values=>values.length ? values.reduce((a,b)=>a+b,0)/values.length : null;
  const nativeOrigin=average(shoulders.map(i=>nativeDepth(frame,i)).filter(Number.isFinite))??0;
  const metricOrigin=average(shoulders.map(i=>world?.[i]?.[2]).filter(Number.isFinite));
  return index=>{
    const z=world?.[index]?.[2];
    if(scale>0 && Number.isFinite(z) && metricOrigin!==null)return (metricOrigin-z)*scale;
    const native=nativeDepth(frame,index);
    return Number.isFinite(native)?(nativeOrigin-native)*depthScale*.42:0;
  };
}
