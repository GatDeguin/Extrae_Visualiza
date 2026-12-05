// Relative POSITION/NORMAL morphs express surface corrections before skeletal skinning.
// The controls describe the visible result of a pose, not measured muscle force.
import { DIGITS } from './kinematics.js';

const unit = value => Math.min(1, Math.max(0, value));
const average = (a,b,c) => (a + b + c) / 3;
const fingerJoints = ['MCP','PIP','DIP'];
const thumbJoints = [null,'MCP','IP'];
export function updateTissue(meshes, rig, preset, overrides = [], spread = [], opposition = null) {
  const neutral = rig.values('rest');
  const base = rig.values(preset);
  const flex = [];
  const values = new Map();
  for (let f=0; f<DIGITS.length; f++) {
    const digit = DIGITS[f];
    const joints = f===0 ? thumbJoints : fingerJoints;
    const bend = [], extension = [];
    for (let j=0; j<3; j++) {
      const angle = unit((overrides?.[f]?.[j] ?? base[f][j]) / 100);
      const rest = neutral[f][j] / 100;
      bend[j] = unit((angle - rest) / Math.max(.05, 1-rest));
      extension[j] = unit((rest - angle) / Math.max(.045, rest));
      if (joints[j]) values.set('Joint_'+digit+'_'+joints[j], bend[j]);
    }
    const mean = average(...bend);
    const open = average(...extension);
    const sideways = unit(Math.abs(spread?.[f] || 0) / 22);
    flex.push(mean);
    // Passive excursion also raises the tendons slightly over a strongly flexed
    // knuckle; active opening and abduction recruit a stronger dorsal contour.
    values.set('Extensor_'+digit, unit(.84*open + .30*mean*mean + .48*sideways));
  }
  const thumbSpread = unit(Math.abs(spread?.[0] || 0) / 22);
  const pinch = Math.sqrt(flex[0] * flex[1]);
  const thenar=unit(.69*flex[0] + .31*pinch + .29*thumbSpread);
  const lift=Number.isFinite(opposition)?(1-thenar)*unit(opposition)*.65:0;
  values.set('Thenar',thenar+lift);
  values.set('Hypothenar', unit(.70*flex[4] + .30*flex[3]));
  let appliedLift=0;
  for (const mesh of meshes) {
    const dictionary = mesh.morphTargetDictionary;
    if (!dictionary || !mesh.morphTargetInfluences) continue;
    for (const [name,value] of values) {
      const target = dictionary[name];
      if (target !== undefined) {
        mesh.morphTargetInfluences[target] = value;
        if(name==='Thenar')appliedLift=lift;
      }
    }
  }
  return appliedLift;
}

// The CPU renderer uses a prefix of the source vertex table for its lower LOD.
// glTF positions and normals use additive targets with neutral values of zero.
export function applyTissueToRest(mesh, vertexCount, outPositions, outNormals) {
  const geometry = mesh.geometry;
  const count = 3 * vertexCount;
  outPositions.set(geometry.attributes.position.array.subarray(0, count));
  outNormals.set(geometry.attributes.normal.array.subarray(0, count));
  const positionTargets = geometry.morphAttributes.position;
  const normalTargets = geometry.morphAttributes.normal;
  const weights = mesh.morphTargetInfluences;
  if (!positionTargets || !weights) return;
  for (let i=0; i<weights.length; i++) {
    const weight = weights[i];
    if (!weight) continue;
    const offset = positionTargets[i].array;
    const normalOffset = normalTargets?.[i]?.array;
    for (let j=0; j<count; j++) {
      outPositions[j] += offset[j]*weight;
      if (normalOffset) outNormals[j] += normalOffset[j]*weight;
    }
  }
}
