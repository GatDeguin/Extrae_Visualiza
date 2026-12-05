import {MathUtils} from './vendor/three.core.min.js';
import {facialJaw, projectedFaceDepth} from './face-projection.js';

const unit = value => MathUtils.clamp(value, 0, 1);
const finite = Number.isFinite;
const offset = (a, b) => a && b ? a.clone().sub(b) : null;
const midpoint = (a, b) => a && b ? a.clone().lerp(b, .5) : null;
const useful = v => v && v.lengthSq() > 1e-12;
const sides = [
  {name:'Left', sign:1, outer:263, inner:362, top:386, bottom:374, iris:473,
    outerBrow:300, innerBrow:336, corner:291, upperLip:267, lowerLip:314},
  {name:'Right', sign:-1, outer:33, inner:133, top:159, bottom:145, iris:468,
    outerBrow:70, innerBrow:107, corner:61, upperLip:37, lowerLip:84},
];
const names = new Set(['browInnerUp','jawOpen','jawLeft','jawRight','jawForward','mouthClose',
  'mouthPucker','mouthFunnel','mouthLeft','mouthRight','cheekPuff']);
for (const {name} of sides) {
  for (const channel of ['browDown','browInnerUp','browOuterUp','noseSneer','eyeBlink','eyeWide','eyeSquint',
    'eyeLookIn','eyeLookOut','eyeLookUp','eyeLookDown','mouthSmile','mouthFrown',
    'mouthStretch','mouthPress','mouthUpperUp','mouthLowerDown']) names.add(channel + name);
}

export function validFaceMotion(motion) {
  return motion != null && typeof motion === 'object' && !Array.isArray(motion)
    && Object.entries(motion).every(([key, v]) => names.has(key) && finite(v) && v >= 0 && v <= 1);
}

export function validEyelidAperture(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys=Object.keys(value);
  return keys.length>0 && keys.every(key=>(key==='L' || key==='R') && finite(value[key]) && value[key]>=0 && value[key]<=1);
}

// Vertical distance between central lid margins in Avatar 3D's head frame,
// divided by its interocular distance. Carry each measured side independently.
export function measuredEyelidAperture(frame, face, depthScale) {
  const noseBase=face[2] ? 2 : 152;
  const anchors=[263,362,33,133,10,noseBase];
  if (frame.interpolated || !anchors.every(i=>face[i])) return;
  const depth=projectedFaceDepth(frame,depthScale);
  const spatial=depth(263)!==null;
  const sameDimensions=i=>(depth(i)!==null)===spatial;
  if (!anchors.every(sameDimensions)) return;
  const point=i=>face[i] ? face[i].clone().setZ(depth(i) ?? 0) : null;
  const f={};
  for (const i of [263,362,33,133,10,2,152,454,234,13,14]) f[i]=point(i);
  const x=offset(f[263],f[33]);
  const up=offset(f[10],f[noseBase]);
  if (!useful(x) || !useful(up)) return;
  x.normalize();
  const z=x.clone().cross(up);
  if (!useful(z)) return;
  z.normalize();
  const y=z.clone().cross(x).normalize();
  const width=f[454] && f[234] ? f[454].distanceTo(f[234]) : 0;
  if (width>1e-5 && f[2] && f[152]) {
    const {advance}=facialJaw(f,{x,y,z},width,frame.face_expression);
    for (const i of [263,362,33,133]) f[i].addScaledVector(z,width*advance(f[i]));
  }
  const span=midpoint(f[263],f[362]).distanceTo(midpoint(f[33],f[133]));
  if (!(span>1e-6)) return;
  const result={};
  for (const {name,top,bottom} of sides) {
    if (!face[top] || !face[bottom] || !sameDimensions(top) || !sameDimensions(bottom)) continue;
    // Tissue corrections to either lid are along z and have zero projection on y.
    const gap=point(top).sub(point(bottom)).dot(y)/span;
    if (finite(gap) && gap<=1) result[name[0]]=Math.max(0,gap);
  }
  if (Object.keys(result).length) return result;
}

function mean(values) {
  const available = values.filter(finite);
  return available.length ? available.reduce((a,b) => a+b) / available.length : undefined;
}

// Gradually recruit upward and downward brow motion around the neutral
// height. A smaller resting brow-to-canthus distance still has a response.
function browActivation(value) {
  const transition = .07;
  return transition * Math.log1p(Math.exp(Math.min(1,value)/transition));
}

// A positive eye twist turns the rig's forward +Z toward anatomical left (+X).
// Fill the six editable controls from the channels actually present this frame.
export function facialControlsFromMotion(motion) {
  const average = (...keys) => mean(keys.map(key => motion[key])) ?? 0;
  function gaze(positive, negative) {
    return average(...positive) - average(...negative);
  }
  return {
    blink:average('eyeBlinkLeft','eyeBlinkRight'), jaw:average('jawOpen'),
    brow:mean([motion.browInnerUp ?? mean([motion.browInnerUpLeft,motion.browInnerUpRight]),
      motion.browOuterUpLeft,motion.browOuterUpRight]) ?? 0,
    smile:average('mouthSmileLeft','mouthSmileRight'),
    lookX:gaze(['eyeLookOutLeft','eyeLookInRight'],['eyeLookInLeft','eyeLookOutRight']),
    lookY:gaze(['eyeLookUpLeft','eyeLookUpRight'],['eyeLookDownLeft','eyeLookDownRight']),
  };
}

// Avatar 3D uses the outer canthi for the transverse axis and forehead to
// nose base for vertical. The jaw is a fallback when the nose is unobserved.
function anchors(f) {
  const across = [[263,33],[362,133],[454,234]].find(([a,b]) => f[a] && f[b]);
  const up = [[10,2],[10,152]].find(([a,b]) => f[a] && f[b]);
  return {across, up};
}

export function headAxes(face, hasDepth) {
  const {across, up} = anchors(face);
  const spatial = [...(across ?? []), ...(up ?? [])].every(hasDepth);
  // Match the depth compression and limits used by projectFrame('face').
  const z = i => face[i] && hasDepth(i) ? face[i].z : undefined;
  const origin = mean([z(234),z(454)]) ?? z(1) ?? 0;
  function direction(pair) {
    if (!pair) return null;
    const [a,b] = pair, delta = offset(face[a],face[b]);
    const projected = i => MathUtils.clamp((face[i].z-origin)*.8, -.19, .19);
    delta.z = spatial ? projected(a)-projected(b) : 0;
    return delta;
  }
  return {across:direction(across), up:direction(up)};
}

function geometry(f) {
  const result = {};
  const record = (key, value) => { if (finite(value)) result[key] = unit(value); };
  const {across, up} = anchors(f);
  const x = across && offset(f[across[0]], f[across[1]]).normalize();
  const vertical = up && offset(f[up[0]], f[up[1]]);
  const y = vertical && useful(x) && vertical.projectOnPlane(x).normalize();
  // The neutral mesh spans 1.724 times its outer-canthal breadth.
  const faceWidth = offset(f[454],f[234])?.length() ?? offset(f[263],f[33])?.length()*1.724;
  const innerRaises = [];
  for (const s of sides) {
    const {name, sign} = s;
    const horizontal = offset(f[s.outer],f[s.inner])?.multiplyScalar(sign);
    if (!useful(horizontal)) continue;
    const width = horizontal.length();
    horizontal.divideScalar(width);
    const center = midpoint(f[s.outer], f[s.inner]);
    const lids = offset(f[s.top], f[s.bottom]);
    const eyeUp = (useful(y) ? y.clone() : lids?.clone())?.projectOnPlane(horizontal).normalize();
    // Coincident, observed lid margins also establish closure on an isolated eye.
    const aperture = lids ? Math.max(0, useful(eyeUp) ? lids.dot(eyeUp)/width : 0) : undefined;
    if (finite(aperture)) {
      record('eyeBlink'+name, (.245-aperture)/.20);
      record('eyeWide'+name, (aperture-.37)/.18);
    }
    const iris = offset(f[s.iris], center);
    if (iris && aperture >= .06) {
      const outward = sign*iris.dot(horizontal)/width*3;
      record('eyeLookOut'+name, outward);
      record('eyeLookIn'+name, -outward);
      if (useful(eyeUp)) {
        const elevation = iris.dot(eyeUp)/width*4;
        record('eyeLookUp'+name, elevation);
        record('eyeLookDown'+name, -elevation);
      }
    }
    if (useful(eyeUp)) {
      const outer = offset(f[s.outerBrow],f[s.outer]), inner = offset(f[s.innerBrow],f[s.inner]);
      // Brow height uses a stable cranial breadth when visible. A side in
      // isolation can supply its own canthal width (1/5.77 of neutral breadth).
      const full = useful(y) && faceWidth > 1e-6;
      const browHeight = delta => delta.dot(full ? y : eyeUp)/(full ? faceWidth : width*5.77);
      if (outer) record('browOuterUp'+name, browActivation((browHeight(outer)-.105)*12));
      if (inner) {
        const height = browHeight(inner);
        const raise = unit(browActivation((height-.142)*12));
        record('browInnerUp'+name, raise);
        innerRaises.push(raise);
        record('browDown'+name, browActivation((.134-height)*14));
      }
    }
  }
  record('browInnerUp', mean(innerRaises));

  const lipAxis = offset(f[291],f[61]), gap = offset(f[13],f[14]);
  const mouthWidth = lipAxis?.length();
  if (gap && mouthWidth > 1e-6) {
    const opening = useful(y) ? gap.dot(y) : gap.projectOnPlane(lipAxis.divideScalar(mouthWidth)).length();
    record('jawOpen', (opening/mouthWidth-.025)*2.8);
  }
  if (!(useful(y) && useful(x))) return result;
  const width = faceWidth;
  if (!(width > 1e-6)) return result;
  const lateral = (a,b) => offset(f[a],f[b])?.dot(x) / width;
  const height = (a,b) => offset(f[a],f[b])?.dot(y) / width;
  const jawShift = lateral(152,2), lipShift = lateral(0,2);
  record('jawLeft', (jawShift-.012)*9);
  record('jawRight', (-jawShift-.012)*9);
  record('mouthLeft', (lipShift-.012)*12);
  record('mouthRight', (-lipShift-.012)*12);
  for (const s of sides) {
    const lift = height(s.corner,13);
    const cornerHeight = height(s.corner,2), half = s.sign*lateral(s.corner,13);
    // A smile raises and widens that corner relative to the maxilla. An open
    // vowel can move the middle of the lip without pulling either corner up.
    record('mouthSmile'+s.name, (cornerHeight+.134+.9*(half-.16))*11);
    record('mouthFrown'+s.name, Math.min(-lift-.025, -cornerHeight-.143)*14);
    record('mouthStretch'+s.name, (half-.17)*9);
    record('mouthUpperUp'+s.name, (height(s.upperLip,2)+.10)*10);
    record('mouthLowerDown'+s.name, (.24-height(s.lowerLip,152))*12);
  }
  if (mouthWidth > 1e-6 && gap) {
    const narrow = unit((.31-mouthWidth/width)*9);
    const opened = MathUtils.smoothstep(height(13,14), .035, .12);
    record('mouthPucker', narrow*(1-opened));
    record('mouthFunnel', narrow*opened);
  }
  return result;
}

export function facialMotion(face, blendshapes, hasDepth) {
  const measured = Object.fromEntries(Object.entries(blendshapes).filter(([k]) => names.has(k)));
  const innerLeft = 'browInnerUpLeft', innerRight = 'browInnerUpRight';
  // Standard detector packets have one inner-brow channel for the whole face.
  if ([...names].every(k => k in measured || (k === innerLeft || k === innerRight) && 'browInnerUp' in measured))
    return measured;
  // A missing depth can still support a planar observation. Never compare a
  // measured Z with the placeholder zero of another landmark in the same cue.
  const spatial = face.map((p,i) => p && hasDepth(i) ? p : null);
  const missingZ = face.some((p,i) => p && !spatial[i]);
  const planar = missingZ ? geometry(face.map(p => p && p.clone().setZ(0))) : {};
  const estimates = {...planar, ...geometry(spatial)};
  if ('browInnerUp' in measured) {
    delete estimates[innerLeft];
    delete estimates[innerRight];
  }
  const motion = {...estimates, ...measured};
  if (!('browInnerUp' in measured) && (innerLeft in measured || innerRight in measured))
    motion.browInnerUp = mean([motion[innerLeft],motion[innerRight]]);
  return motion;
}
