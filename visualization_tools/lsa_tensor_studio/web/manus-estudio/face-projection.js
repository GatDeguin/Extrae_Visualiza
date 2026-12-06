import {FACE_START, nativeDepth, observedXY} from './h553-observations.js';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
function smoothstep(value, low, high) {
  const t = clamp((value-low)/(high-low), 0, 1);
  return t*t*(3-2*t);
}

// Avatar 3D registers the face at the temples (or nasal tip), then compresses
// its depth. Its subsequent whole-head translation cancels in local distances.
export function projectedFaceDepth(frame, depthScale) {
  const anchor = i => observedXY(frame, FACE_START+i) ? nativeDepth(frame, FACE_START+i) : null;
  const temples = [anchor(234), anchor(454)].filter(Number.isFinite);
  const nose = anchor(1);
  const origin = temples.length ? temples.reduce((a,b) => a+b, 0)/temples.length : Number.isFinite(nose) ? nose : 0;
  return i => {
    const z = nativeDepth(frame, FACE_START+i);
    return Number.isFinite(z) ? clamp((origin-z)*depthScale*.8, -.19, .19) : null;
  };
}

// This is the depth displacement applied by Avatar 3D's facial tissue. A
// caller measuring selected landmarks can evaluate just those same points.
export function facialJaw(points, frame, width, expression) {
  const nose=points[2], chin=points[152];
  const vertical=(a,b)=>a && b ? a.clone().sub(b).dot(frame.y)/width : 0;
  const signal=(key,estimate)=>Number.isFinite(expression?.[key]) ? clamp(expression[key],0,1) : estimate;
  const jaw=signal('jawOpen',.58*smoothstep(vertical(nose,chin),.49,.68)+.42*smoothstep(vertical(points[13],points[14]),.016,.17));
  const hinge=points[454] && points[234] && points[454].clone().lerp(points[234],.5).addScaledVector(frame.z,-.12*width);
  const protraction=signal('jawForward',jaw*.30);
  function advance(point) {
    if (!hinge || !chin || !point || !nose) return 0;
    const below=vertical(nose,point);
    if (below<=.17) return 0;
    const v=point.clone().sub(hinge);
    return clamp(v.clone().applyAxisAngle(frame.x,-.024*jaw).sub(v).dot(frame.z)/width + .014*protraction,-.020,.024)
      *smoothstep(below,.17,.50);
  }
  return {jaw,hinge,advance};
}
