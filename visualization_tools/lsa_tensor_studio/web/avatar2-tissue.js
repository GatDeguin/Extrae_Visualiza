import * as THREE from './vendor/three/three.module.min.js';
import {bodyFrame, carpalDirection, SHOULDER_FIT, thoraxFrame} from './body-anatomy.js';
export {createArmTissue, MAX_MANUS_ARM_TISSUE} from './body-anatomy.js';

const unit = value => Math.min(1, Math.max(0, value));
const ease = value => {
  const t = unit(value);
  return t * t * (3 - 2 * t);
};
const vector = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const finite = point => point != null && Number.isFinite(point.x + point.y + point.z);
const trace = (a, b) => vector().subVectors(b, a);
const between = (a, b, t) => vector().lerpVectors(a, b, t);
// Relative profiles from MANUS' hand anatomy. The actual length is supplied
// by the observed Avatar joint endpoints rather than by the MANUS hand rig.
const shafts = {
  long: [[0,.58],[.045,.94],[.10,1],[.22,.65],[.40,.50],[.64,.46],[.80,.58],[.91,.86],[.96,.93],[1,.52]],
  metacarpal: [[0,.33],[.025,.74],[.065,.99],[.12,.89],[.22,.65],[.38,.54],[.60,.52],[.74,.58],[.83,.76],[.88,.92],[.93,1],[.97,.83],[1,.35]],
  proximal: [[0,.38],[.018,.75],[.05,1],[.10,.96],[.16,.77],[.29,.57],[.44,.52],[.61,.51],[.74,.55],[.84,.68],[.91,.83],[.96,.79],[1,.35]],
  middle: [[0,.38],[.025,.85],[.07,1],[.13,.92],[.22,.69],[.42,.55],[.65,.54],[.81,.68],[.90,.84],[.96,.82],[1,.30]],
  distal: [[0,.42],[.035,.89],[.09,1],[.17,.85],[.27,.60],[.43,.49],[.58,.48],[.68,.61],[.78,.81],[.88,.91],[.95,.73],[.985,.42],[1,.10]],
};
const chains = [[1,2,3,4],[5,6,7,8],[9,10,11,12],[13,14,15,16],[17,18,19,20]];
const fingers = ['pulgar', 'índice', 'medio', 'anular', 'meñique'];
const midFingerBase = 9;
// MANUS carpal centers, axes and rest angles. Converted to ratios of the
// observed palm so the model does not assume a metric MediaPipe scale.
const carpalProfiles = [
  ['Escafoides',-15,20,.4,7.6,4.3,5.7,-20],
  ['Semilunar',0,21.8,3.9,7.1,3.9,5.7,-3],
  ['Piramidal',15,20.8,2.4,7.1,3.9,5.6,13],
  ['Pisiforme',21,18.8,-6.4,4,3.8,3.8,-8],
  ['Trapecio',-23,27.1,-5.2,5.9,4.5,5.4,-13],
  ['Trapezoide',-14.1,27.4,7.2,5,4.3,5,-5],
  ['Grande',-2,29.2,5.7,6.7,5.6,5.6,2],
  ['Ganchoso',13.5,28.5,3.8,7.2,5.3,5.8,14],
];
const layerColors = {bones: 0xe7d4ac, muscles: 0xb65344, tendons: 0xe2b96d};
const isBody = layers => layers.bones || layers.muscles || layers.tendons;
const shaftSides = 12;

function lathe(profile) {
  return new THREE.LatheGeometry([[0,0], ...profile, [1,0]].map(([t,r]) => new THREE.Vector2(r,t-.5)), shaftSides);
}

const belly = Array.from({length: 15}, (_, index) => {
  const t = index / 14;
  return [t, .04 + .96 * Math.sin(Math.PI * t ** .82) ** .77];
});

function mesh(group, geometry, material, name) {
  const node = new THREE.Mesh(geometry, material);
  node.name = name;
  node.frustumCulled = false;
  node.visible = false;
  // Color-coded optional inspection; visible through the unmodified outer skin.
  node.renderOrder = material.userData.anatomyLayer === 'bones' ? 6 : 5;
  group.add(node);
  return node;
}

function place(node, from, to, radius, aspect = 1) {
  if (!finite(from) || !finite(to) || !(radius > 0)) {
    node.visible = false;
    return;
  }
  const length = from.distanceTo(to);
  if (length < .0001) {
    node.visible = false;
    return;
  }
  node.visible = true;
  node.position.lerpVectors(from, to, .5);
  node.quaternion.setFromUnitVectors(Y, direction.subVectors(to, from).divideScalar(length));
  node.scale.set(radius, length, radius * aspect);
}

const Y = vector(0, 1, 0);
const FRONT = vector(0, 0, 1);
const X = vector(1, 0, 0);
const direction = vector();
const routeProfiles = {
  flexor: {name:'Ruta flexora del carpo', muscleRadius:.57, muscleAspect:.66, cuffRadius:.038, digitRadius:.23, digitAspect:.60, sign:1},
  extensor: {name:'Ruta extensora del carpo', muscleRadius:.51, muscleAspect:.72, cuffRadius:.034, digitRadius:.21, digitAspect:.57, sign:-1},
};
const routeIntervals = 7;
const elbowIntervals = 12;
const routeSides = 8;
const routeVertices = (routeIntervals + 1) * routeSides;
const routeIndices = routeIntervals * routeSides * 6;
const routeRing = Array.from({length:routeSides}, (_, i) => {
  const angle = i * Math.PI * 2 / routeSides;
  return [Math.sin(angle), Math.cos(angle)];
});

function wristRouteGeometry(paths = 2 + chains.length, intervals = routeIntervals) {
  const geometry = new THREE.BufferGeometry();
  const vertices = (intervals + 1) * routeSides;
  for (const name of ['position','normal']) {
    geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(paths * vertices * 3), 3)
      .setUsage(THREE.DynamicDrawUsage));
  }
  const index = [];
  for (let path = 0; path < paths; path++) {
    for (let step = 0; step < intervals; step++) {
      for (let i = 0; i < routeSides; i++) {
        const start = path * vertices + step * routeSides, next = (i + 1) % routeSides;
        index.push(start + i, start + next, start + i + routeSides,
          start + next, start + next + routeSides, start + i + routeSides);
      }
    }
  }
  geometry.setIndex(index);
  return geometry;
}

function forwardTangent(heading, axis, alignment) {
  if (alignment >= .16) return heading;
  const lateral = heading.clone().addScaledVector(axis, -alignment);
  if (lateral.lengthSq() < 1e-8) return axis;
  return lateral.normalize().multiplyScalar(Math.sqrt(1 - .16 ** 2)).addScaledVector(axis, .16);
}

function wristSpan(from, to, alongFrom, alongTo, aspect0, aspect1, radialBend = null) {
  const chord = trace(from, to), reach = chord.length() / 3;
  if (reach < .0001) return null;
  const chordDirection = chord.normalize();
  const startDot = alongFrom.dot(chordDirection), endDot = alongTo.dot(chordDirection);
  const lead = reach * THREE.MathUtils.clamp(1 + startDot, .30, 1);
  const trail = reach * THREE.MathUtils.clamp(1 + endDot, .30, 1);
  const entry = forwardTangent(alongFrom, chordDirection, startDot);
  const exit = forwardTangent(alongTo, chordDirection, endDot);
  const a = from.clone().addScaledVector(entry, lead);
  const b = to.clone().addScaledVector(exit, -trail);
  // A radial contribution bends the distal branch with the thumb without
  // replacing its tangent at the metacarpal interface.
  if (radialBend) radialBend.addScaledVector(chordDirection, -radialBend.dot(chordDirection)).clampLength(0, reach * .54);
  const curve = new THREE.CubicBezierCurve3(from, a, b, to);
  const middle = trace(a, b);
  const centers = [], axes = [];
  // Resolving an almost sideways exit at the fork needs more rings near it.
  const samplingExponent = 1 + .55 * ease((.24 - startDot) / .20);
  for (let step = 0; step <= routeIntervals; step++) {
    const t = (step / routeIntervals) ** samplingExponent;
    const u = 1 - t;
    const point = curve.getPoint(t);
    const tangent = entry.clone().multiplyScalar(lead * u * u)
      .addScaledVector(middle, 2 * u * t).addScaledVector(exit, trail * t * t);
    if (radialBend) {
      point.addScaledVector(radialBend, 16 * t * t * u * u);
      tangent.addScaledVector(radialBend, 32 * t * u * (u - t) / 3);
    }
    centers.push(point);
    axes.push(step === 0 ? alongFrom : step === routeIntervals ? alongTo : tangent.normalize());
  }
  // Transport the ring through the bend. Rebuilding each ring from world Y
  // can roll by nearly a half turn when the wrist points down.
  const frames = [new THREE.Quaternion().setFromUnitVectors(Y, alongFrom)];
  const bend = new THREE.Quaternion();
  for (let step = 1; step <= routeIntervals; step++)
    frames.push(bend.setFromUnitVectors(axes[step-1], axes[step]).clone().multiply(frames[step-1]));
  const last = new THREE.Quaternion().setFromUnitVectors(Y, alongTo);
  const difference = frames.at(-1).clone().invert().multiply(last);
  const roll = 2 * Math.atan2(difference.y, difference.w) % (Math.PI * 2);
  const correction = roll - (Math.abs(roll) > Math.PI ? Math.sign(roll) * (Math.PI * 2) : 0);
  const aspects = frames.map((_, step) => THREE.MathUtils.lerp(aspect0, aspect1, step / routeIntervals));
  frames.forEach((frame, step) => frame.multiply(bend.setFromAxisAngle(Y, step * correction / routeIntervals)));
  frames[routeIntervals] = last;

  // Limit the longitudinal reach of each ring to less than half the gap to
  // its neighbor. The inside of a sharp bend then has room to wrap the curve.
  const limits = axes.map(() => Infinity);
  const chordLocal = vector();
  for (let step = 1; step <= routeIntervals; step++) {
    const dir = trace(centers[step-1], centers[step]);
    const stepLength = dir.length();
    dir.divideScalar(stepLength);
    for (const ring of [step-1, step]) {
      chordLocal.copy(dir).applyQuaternion(bend.copy(frames[ring]).invert());
      const skew = Math.hypot(chordLocal.x, chordLocal.z * aspects[ring]);
      limits[ring] = Math.min(limits[ring], .32 * stepLength / Math.max(skew, 1e-8));
    }
  }
  return {centers, frames, aspects, limits};
}

function writeWristSpan(geometry, slot, path, r0, r1) {
  const {position, normal} = geometry.attributes;
  const ringPoint = vector(), ringNormal = vector();
  const {centers, frames, aspects, limits} = path;
  for (let step = 0; step <= routeIntervals; step++) {
    const t = step / routeIntervals;
    const rotation = frames[step], aspect = aspects[step];
    const radius = step === 0 ? r0 : step === routeIntervals ? r1 : Math.min(THREE.MathUtils.lerp(r0, r1, t), limits[step]);
    routeRing.forEach(([x, z], i) => {
      const vertex = slot * routeVertices + step * routeSides + i;
      ringPoint.set(x * radius, 0, z * radius * aspect).applyQuaternion(rotation).add(centers[step]);
      ringNormal.set(x, 0, z / aspect).normalize().applyQuaternion(rotation);
      position.setXYZ(vertex, ringPoint.x, ringPoint.y, ringPoint.z);
      normal.setXYZ(vertex, ringNormal.x, ringNormal.y, ringNormal.z);
    });
  }
}

function updateWristRoute(node, forearm, wrist, basis, pad, attachments, key) {
  node.visible = false;
  node.userData.stations = null;
  if (!attachments?.length) return;
  const {along, radial, width, length} = basis;
  const {sign, muscleAspect, cuffRadius, digitRadius, digitAspect} = routeProfiles[key];
  const {origin, heading, radius} = forearm[key];
  const cuffDirection = carpalDirection(forearm.axis, {along, across:radial});
  const cuff = wrist.clone().addScaledVector(pad, sign * .80);
  const nearest = Math.min(...attachments.map(({from}) => trace(cuff, from[key]).dot(along) / length));
  // Keep the fork closer to the cuff when a folded thumb points proximally.
  const fork = cuff.clone().addScaledVector(along, length * THREE.MathUtils.clamp(nearest - .08, .06, .16));
  const trunkRadius = width * cuffRadius;
  const {geometry} = node;
  const proximal = wristSpan(origin, cuff, heading, cuffDirection, muscleAspect, digitAspect);
  const distal = wristSpan(cuff, fork, cuffDirection, along, digitAspect, digitAspect);
  if (!proximal || !distal) return;
  const branches = attachments.flatMap(({digit, from, to, size}) => {
    const radialBend = digit === 0 ? radial.clone().multiplyScalar(width * (sign > 0 ? .055 : .13)) : null;
    const path = wristSpan(fork, from[key], along, trace(from[key], to[key]).normalize(), digitAspect, digitAspect, radialBend);
    return path ? [{digit, end:from[key], radius:size * digitRadius, path}] : [];
  });
  if (!branches.length) return;
  const cuffSize = Math.min(trunkRadius, proximal.limits.at(-1), distal.limits[0]);
  const forkSize = Math.min(trunkRadius, distal.limits.at(-1), ...branches.map(({path}) => path.limits[0]));
  writeWristSpan(geometry, 0, proximal, radius, cuffSize);
  writeWristSpan(geometry, 1, distal, cuffSize, forkSize);
  const digits = {};
  branches.forEach((branch, slot) => {
    digits[fingers[branch.digit]] = branch.end;
    writeWristSpan(geometry, 2 + slot, branch.path, forkSize, branch.radius);
  });
  const slot = 2 + branches.length;
  geometry.setDrawRange(0, slot * routeIndices);
  geometry.attributes.position.needsUpdate = geometry.attributes.normal.needsUpdate = true;
  geometry.boundingSphere = null; // Raycasting must recompute the bound for this pose.
  node.userData.stations = {origin, cuff, fork, digits};
  node.visible = true;
}

function guide(axis, front) {
  const across = vector().crossVectors(axis, front).normalize();
  if (across.lengthSq() < .5) across.crossVectors(axis, Y).normalize();
  if (across.lengthSq() < .5) across.crossVectors(axis, X).normalize();
  return {across, forward: vector().crossVectors(across, axis).normalize()};
}

function shaftFrame(from, to, radius, aspect) {
  const axis = trace(from, to);
  const length = axis.length();
  const rotation = new THREE.Quaternion().setFromUnitVectors(Y, axis.normalize());
  return {from, to, axis, length, radius, aspect, rotation, inverse:rotation.clone().invert()};
}

function shaftRadius(shaft, t) {
  const profile = shafts.long;
  const next = profile.findIndex(([at]) => at >= t);
  if (next <= 0) return shaft.radius * profile[next < 0 ? profile.length - 1 : 0][1];
  const [a, r0] = profile[next - 1], [b, r1] = profile[next];
  return shaft.radius * THREE.MathUtils.lerp(r0, r1, (t - a) / (b - a));
}

const shaftSector = 2 * Math.PI / shaftSides;

// The lathe is polygonal. Use the intersection with its side rather than
// a circumscribed ellipse so the insertion stays on its rendered surface.
function shaftSectionRadius(shaft, t, x, z) {
  const angle = Math.atan2(x, z / shaft.aspect);
  const angleInSector = ((angle % shaftSector) + shaftSector) % shaftSector;
  return shaftRadius(shaft, t) * Math.cos(shaftSector / 2) / Math.cos(angleInSector - shaftSector / 2);
}

function shaftPoint(shaft, t, toward, margin = 0) {
  const local = toward.clone().applyQuaternion(shaft.inverse);
  const radial = Math.hypot(local.x, local.z / shaft.aspect);
  const reach = shaftSectionRadius(shaft, t, local.x, local.z);
  if (radial < .0001) local.set(0, 0, reach * shaft.aspect);
  else local.multiplyScalar(reach / radial).setY(0);
  if (margin) local.addScaledVector(local.clone().normalize(), margin);
  local.y = t * shaft.length;
  return local.applyQuaternion(shaft.rotation).add(shaft.from);
}

function shaftGap(shaft, point) {
  const local = trace(shaft.from, point).applyQuaternion(shaft.inverse);
  const t = local.y / shaft.length;
  if (t < 0 || t > 1) return Math.max(-local.y, local.y - shaft.length);
  return (Math.hypot(local.x, local.z / shaft.aspect) - shaftSectionRadius(shaft, t, local.x, local.z)) * shaft.aspect;
}

function elbowInsertion(bone, opposite, humerus, toward, depth) {
  // Resolve the landing on the proximal shaft first. Adjacent bones have
  // overlapping envelopes in deep flexion, so test surface directions in
  // order of angular distance from the anatomical approach.
  let best = shaftPoint(bone, depth[0], toward), clearance = -Infinity;
  for (const turn of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6]) {
    const radial = toward.clone().applyAxisAngle(bone.axis, turn * shaftSector);
    for (const t of depth) {
      const candidate = shaftPoint(bone, t, radial);
      const gap = Math.min(shaftGap(humerus, candidate), shaftGap(opposite, candidate));
      if (gap >= 0) return candidate;
      if (gap > clearance) { best = candidate; clearance = gap; }
    }
  }
  return best;
}

function clearShaft(local, shaft, padding) {
  const t = local.y / shaft.length;
  if (t < 0 || t > 1) return local;
  // Push the centerline along the outside of the shaft. The enclosing
  // ellipse leaves room for the tendon thickness and for the polygonal rings.
  const radial = Math.hypot(local.x, local.z / shaft.aspect);
  const radius = shaftRadius(shaft, t) + padding / shaft.aspect;
  if (radial < 1e-8) local.z = radius * shaft.aspect;
  else if (radial < radius) {
    local.x *= radius / radial;
    local.z *= radius / radial;
  }
  return local;
}

function updateElbowTendon(node, root, insertion, humerus, opposite, radius, aspect) {
  place(node, root, insertion, radius, aspect);
  node.userData.stations = null;
  if (!node.visible) return;
  const local = point => trace(humerus.from, point).applyQuaternion(humerus.inverse);
  const begin = local(root), end = local(insertion);
  const angleStart = Math.atan2(begin.x, begin.z / humerus.aspect);
  const angleEnd = Math.atan2(end.x, end.z / humerus.aspect);
  const turn = Math.atan2(Math.sin(angleEnd - angleStart), Math.cos(angleEnd - angleStart));
  const radialStart = Math.hypot(begin.x, begin.z / humerus.aspect);
  const radialEnd = Math.hypot(end.x, end.z / humerus.aspect);
  const centers = Array.from({length:elbowIntervals + 1}, (_, step) => {
    if (!step) return root;
    if (step === elbowIntervals) return insertion;
    // A direct chord through a deep elbow flexion can cut across the
    // epicondyle even with two valid endpoints. Turn gradually around it.
    const t = step / elbowIntervals;
    const angle = angleStart + turn * t;
    const reach = THREE.MathUtils.lerp(radialStart, radialEnd, t);
    const along = THREE.MathUtils.lerp(begin.y, end.y, t);
    const section = vector(Math.sin(angle) * reach, along, Math.cos(angle) * reach * humerus.aspect);
    const point = clearShaft(section, humerus, radius * 1.05).applyQuaternion(humerus.rotation).add(humerus.from);
    // Preserve the same landing when an adjacent shaft blocks the approach.
    const nearOther = trace(opposite.from, point).applyQuaternion(opposite.inverse);
    clearShaft(nearOther, opposite, radius * .75).applyQuaternion(opposite.rotation).add(opposite.from);
    return clearShaft(local(nearOther), humerus, radius * .70).applyQuaternion(humerus.rotation).add(humerus.from);
  });
  const inverse = node.quaternion.clone().invert();
  const vertex = vector(), normal = vector();
  const rotation = new THREE.Quaternion();
  const advance = new THREE.Quaternion();
  const previous = vector();
  const {geometry} = node;
  for (let step = 0; step <= elbowIntervals; step++) {
    const center = centers[step];
    const tangent = trace(centers[Math.max(0, step - 1)], centers[Math.min(elbowIntervals, step + 1)]).normalize();
    if (!step) rotation.setFromUnitVectors(Y, tangent);
    else rotation.premultiply(advance.setFromUnitVectors(previous, tangent));
    previous.copy(tangent);
    for (const [ring, [x,z]] of routeRing.entries()) {
      const index = step * routeSides + ring;
      vertex.set(x * radius, 0, z * radius * aspect).applyQuaternion(rotation).add(center)
        .sub(node.position).applyQuaternion(inverse).divide(node.scale);
      normal.set(x, 0, z / aspect).applyQuaternion(rotation).applyQuaternion(inverse).multiply(node.scale).normalize();
      geometry.attributes.position.setXYZ(index, vertex.x, vertex.y, vertex.z);
      geometry.attributes.normal.setXYZ(index, normal.x, normal.y, normal.z);
    }
  }
  geometry.attributes.position.needsUpdate = geometry.attributes.normal.needsUpdate = true;
  geometry.boundingSphere = null;
  node.userData.stations = centers;
}

function armAnatomy(label, make) {
  return {
    humerus: make('bones', 'long', 'Húmero ' + label),
    head: make('bones', 'carpal', 'Cabeza del húmero ' + label),
    radius: make('bones', 'long', 'Radio ' + label),
    ulna: make('bones', 'long', 'Cúbito ' + label),
    biceps: make('muscles', 'belly', 'Bíceps braquial ' + label),
    triceps: make('muscles', 'belly', 'Tríceps braquial ' + label),
    brachioradialis: make('muscles', 'belly', 'Braquiorradial ' + label),
    flexors: make('muscles', 'belly', 'Flexores del antebrazo ' + label),
    extensors: make('muscles', 'belly', 'Extensores del antebrazo ' + label),
    bicepsTendon: make('tendons', 'elbow-route', 'Tendón distal del bíceps ' + label),
    tricepsTendon: make('tendons', 'elbow-route', 'Tendón distal del tríceps ' + label),
  };
}

function updateArm(arm, chain, socket, palm, span, front, layers, side) {
  const [marker, b, c] = chain || [];
  const a=socket || marker;
  arm.bicepsTendon.userData.stations = arm.tricepsTendon.userData.stations = null;
  if (!finite(a) || !finite(b) || !(span > 0)) {
    for (const node of Object.values(arm)) node.visible = false;
    return;
  }
  const upper = trace(a, b).normalize();
  const lower = finite(c) && b.distanceToSquared(c) > 1e-8 ? trace(b, c).normalize() : null;
  const upperGuide = guide(upper, front);
  const compression = lower ? .5 * (1 - upper.dot(lower)) : 0;
  const upperDist = Math.min(span * .075, a.distanceTo(b) * .24);
  const humerus = layers.muscles || layers.tendons ? shaftFrame(a, b, upperDist * .48, .88) : null;
  if (layers.bones) {
    place(arm.humerus, a, b, upperDist * .48, .88);
    arm.head.visible=Boolean(socket) && arm.humerus.visible;
    if (arm.head.visible) {
      arm.head.position.copy(a);
      arm.head.scale.setScalar(upperDist*.58);
    }
  }
  const anterior = upperGuide.forward;
  const bicepsSize = upperDist * .10, tricepsSize = upperDist * .11;
  // Reuse each myotendinous junction even when only the tendon is displayed.
  const bicepsJunction = humerus && shaftPoint(humerus, .90, anterior, bicepsSize);
  const tricepsJunction = humerus && shaftPoint(humerus, .95, anterior.clone().negate(), tricepsSize);
  if (layers.muscles) {
    place(arm.biceps, between(a, b, .15).addScaledVector(anterior, upperDist * .67), bicepsJunction,
      upperDist * (.53 + .14 * compression), .68);
    place(arm.triceps, between(a, b, .11).addScaledVector(anterior, -upperDist * .67), tricepsJunction,
      upperDist * (.59 - .09 * compression), .72);
  }
  if (!lower) {
    // A missing wrist masks the forearm and its insertions, independently of
    // the shoulder–elbow segment. Zero compression is the neutral upper pose.
    for (const node of [arm.radius, arm.ulna, arm.brachioradialis, arm.flexors, arm.extensors,
      arm.bicepsTendon, arm.tricepsTendon]) node.visible = false;
    return;
  }
  const lowerGuide = guide(lower, front);
  const lowerDist = Math.min(span * .057, b.distanceTo(c) * .20);
  const radialSign = side ? -1 : 1;
  if (layers.bones || layers.tendons) {
    const proximalRadial = lowerGuide.across.clone().multiplyScalar(radialSign);
    const distalRadial = palm?.radial ?? proximalRadial;
    const proximalRadius = b.clone().addScaledVector(proximalRadial, lowerDist * .54);
    const distalRadius = c.clone().addScaledVector(distalRadial, lowerDist * .46);
    const proximalUlna = b.clone().addScaledVector(proximalRadial, -lowerDist * .32);
    const distalUlna = c.clone().addScaledVector(proximalRadial, -lowerDist * .36)
      .addScaledVector(distalRadial, -lowerDist * .11);
    const radiusSize = lowerDist * .49, ulnaSize = lowerDist * .40;
    if (layers.bones) {
      place(arm.radius, proximalRadius, distalRadius, radiusSize, .88);
      place(arm.ulna, proximalUlna, distalUlna, ulnaSize, .85);
    }
    if (layers.tendons) {
      const radius = shaftFrame(proximalRadius, distalRadius, radiusSize, .88);
      const ulna = shaftFrame(proximalUlna, distalUlna, ulnaSize, .85);
      const radiusInsert = elbowInsertion(radius, ulna, humerus, lowerGuide.forward, [.16,.12,.23]);
      const ulnaInsert = elbowInsertion(ulna, radius, humerus, lowerGuide.forward.clone().negate(), [.055,.021,.095]);
      updateElbowTendon(arm.bicepsTendon, bicepsJunction, radiusInsert,
        humerus, ulna, bicepsSize, .63);
      updateElbowTendon(arm.tricepsTendon, tricepsJunction, ulnaInsert,
        humerus, radius, tricepsSize, .58);
    }
  }
  if (layers.muscles || (layers.tendons && palm)) {
    const bellyHead = between(b, c, .14);
    const bellyTail = between(b, c, .79);
    const heads = [bellyHead.clone().addScaledVector(lowerGuide.forward, lowerDist * .75),
      bellyHead.clone().addScaledVector(lowerGuide.forward, -lowerDist * .72)];
    const ends = [bellyTail.clone().addScaledVector(lowerGuide.forward, lowerDist * .43),
      bellyTail.clone().addScaledVector(lowerGuide.forward, -lowerDist * .47)];
    if (layers.muscles) {
      place(arm.brachioradialis, bellyHead.clone().addScaledVector(lowerGuide.across, lowerDist * .79 * radialSign),
        bellyTail.clone().addScaledVector(lowerGuide.across, lowerDist * .48 * radialSign), lowerDist * .38, .72);
      place(arm.flexors, heads[0], ends[0], lowerDist * routeProfiles.flexor.muscleRadius, routeProfiles.flexor.muscleAspect);
      place(arm.extensors, heads[1], ends[1], lowerDist * routeProfiles.extensor.muscleRadius, routeProfiles.extensor.muscleAspect);
    }
    if (layers.tendons && palm && lowerDist > .0001 && upper.lengthSq() > .5) {
      const attachment = (i, muscleRadius) => ({
        origin:ends[i], heading:trace(heads[i], ends[i]).normalize(), radius:lowerDist * muscleRadius * belly.at(-1)[1],
      });
      return {axis:lower, wrist:c, flexor:attachment(0, routeProfiles.flexor.muscleRadius),
        extensor:attachment(1, routeProfiles.extensor.muscleRadius)};
    }
  }
}

function handAnatomy(label, make) {
  const digits = chains.map((_, index) => {
    const digit = fingers[index];
    const names = ['Metacarpiano','Falange proximal','Falange distal'];
    const kinds = ['metacarpal','proximal','distal'];
    if (index !== 0) {
      names.splice(2, 0, 'Falange media');
      kinds.splice(2, 0, 'middle');
    }
    return {
      shafts: kinds.map((kind, level) => make('bones', kind, `${names[level]} · ${digit} ${label}`)),
      flexors: names.map(() => make('tendons', 'rod', `Flexor · ${digit} ${label}`)),
      extensor: names.map(() => make('tendons', 'rod', `Extensor · ${digit} ${label}`)),
    };
  });
  return {digits,
    carpals:carpalProfiles.map(([name]) => make('bones','carpal',`${name} ${label}`)),
    interossei:chains.slice(1).map((_, index) => make('muscles','belly',`Interóseo dorsal ${index+1} ${label}`)),
    thenar:make('muscles','belly',`Oponente del pulgar ${label}`),
    adductor:make('muscles','belly',`Aductor del pulgar ${label}`),
    hypothenar:make('muscles','belly',`Grupo hipotenar ${label}`),
  };
}

function palmBasis(hand) {
  const [wrist, index, middle, pinky] = [0, 5, midFingerBase, 17].map(slot => hand?.[slot]);
  if (![wrist,index,middle,pinky].every(finite)) return null;
  const along = trace(wrist, middle);
  const radial = trace(pinky, index);
  const length = along.length();
  if (length < .0001) return null;
  along.divideScalar(length);
  radial.addScaledVector(along, -radial.dot(along));
  const width = radial.length();
  if (width < .0001) return null;
  radial.divideScalar(width);
  const normal = vector().crossVectors(radial, along).normalize();
  return {along,radial,normal,length,width};
}

function updateCarpals(nodes, wrist, basis, side) {
  if (!basis) {
    for (const node of nodes) node.visible = false;
    return;
  }
  const {along,radial,normal,width,length} = basis;
  const scale = width / 67;
  const alongScale = length / 78;
  const sign = side ? -1 : 1;
  const orientation = new THREE.Matrix4().makeBasis(radial, along, normal);
  nodes.forEach((node, index) => {
    const [,x,y,z,rx,ry,rz,angle] = carpalProfiles[index];
    node.visible = true;
    node.position.copy(wrist).addScaledVector(radial,-scale*x).addScaledVector(along,alongScale*y)
      .addScaledVector(normal,-sign*scale*z);
    node.quaternion.setFromRotationMatrix(orientation);
    node.rotateZ(-angle * THREE.MathUtils.DEG2RAD);
    node.scale.set(scale*rx,alongScale*ry,scale*rz);
  });
}

function updateHand(model, hand, basis, layers, fallbackWidth, side, forearm, routes) {
  const wrist = hand?.[0];
  const width = basis?.width ?? fallbackWidth;
  // Matches poseHand's palm-facing normal for anatomical left and right.
  const pad = (basis?.normal ?? FRONT).clone().multiplyScalar((side ? -1 : 1) * width * .065);
  const attachments = forearm && basis && forearm.wrist.distanceTo(wrist) <= width * .25 ? [] : null;
  if (layers.bones) updateCarpals(model.carpals, wrist, basis, side);
  for (const [digit, chain] of chains.entries()) {
    const nodes = model.digits[digit];
    const base = hand?.[chain[0]];
    const points = digit === 0 ? [] : [finite(wrist) && finite(base) ? between(base, wrist, .72) : null];
    for (const slot of chain) points.push((points.length === 0 || points.at(-1)) && finite(hand?.[slot]) ? hand[slot] : null);
    // Taper by joint, so both segments touching a joint use its same offset.
    const stations = layers.tendons ? points.map((joint, index) => joint && {
      flexor: joint.clone().addScaledVector(pad, .76 ** index),
      extensor: joint.clone().addScaledVector(pad, -(.76 ** index)),
    }) : null;
    const radii = digit === 0 ? [.090,.073,.048] : [.083,.071,.053,.043];
    for (let level = 0; level < nodes.shafts.length; level++) {
      const a = points[level], b = points[level+1];
      const size = width * [1.02,.98,1,.88,.75][digit] * radii[level];
      if (layers.bones) place(nodes.shafts[level], a, b, size, .84);
      if (stations) {
        const from = stations[level], to = stations[level+1];
        place(nodes.flexors[level], from?.flexor, to?.flexor, size * routeProfiles.flexor.digitRadius, routeProfiles.flexor.digitAspect);
        place(nodes.extensor[level], from?.extensor, to?.extensor, size * routeProfiles.extensor.digitRadius, routeProfiles.extensor.digitAspect);
        if (attachments && level === 0 && nodes.flexors[level].visible && nodes.extensor[level].visible)
          attachments.push({digit, from, to, size});
      }
    }
  }
  if (layers.tendons) {
    for (const key of Object.keys(routeProfiles)) updateWristRoute(routes[key], forearm, wrist, basis, pad, attachments, key);
  }
  if (layers.muscles) {
    const palmPoint = (slot, fraction, depth) => finite(wrist) && finite(hand?.[slot])
      ? between(wrist, hand[slot], fraction).addScaledVector(pad, depth) : null;
    place(model.thenar, palmPoint(1,.56,1.15), palmPoint(2,.92,.90), width*.101,.68);
    place(model.adductor, palmPoint(9,.53,.81), palmPoint(2,.92,.45), width*.073,.56);
    place(model.hypothenar, palmPoint(17,.28,1.18), palmPoint(17,.89,.89), width*.081,.71);
    const roots = [2,5,9,13,17];
    model.interossei.forEach((node,index) => {
      const a = palmPoint(roots[index],.31,-.74), b = palmPoint(roots[index+1],.82,-.70);
      place(node, a, b, width*(index === 0 ? .066 : .039), .64);
    });
  }
}

function bodyAnatomy(make) {
  const center = {spine: make('bones','long','Columna toracolumbar'), sternum: make('bones','long','Esternón'),
    pelvis: make('bones','long','Cintura pélvica')};
  const sides = ['izq.', 'der.'].map(label => ({
    clavicle: make('bones','long','Clavícula '+label),
    scapula: make('bones','scapula','Escápula '+label),
    glenoide: make('bones','long','Glenoides '+label),
    femur: make('bones','long','Fémur '+label), shin: make('bones','long','Tibia '+label),
    foot: make('bones','long','Arco del pie '+label),
    deltoid: make('muscles','belly','Deltoides '+label),
    pectoral: make('muscles','belly','Pectoral mayor '+label),
    quadriceps: make('muscles','belly','Cuádriceps '+label),
    calf: make('muscles','belly','Gastrocnemio '+label),
    achilles: make('tendons','rod','Tendón de Aquiles '+label),
  }));
  for (const {scapula} of sides) scapula.matrixAutoUpdate=false;
  return {center,sides};
}

function scapulaGeometry() {
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute([
    0,0,.5, 1,0,.5, 0,1,.5,
    0,0,-.5, 1,0,-.5, 0,1,-.5,
  ],3));
  geometry.setIndex([0,1,2, 3,5,4, 0,3,4, 0,4,1, 1,4,5, 1,5,2, 2,5,3, 2,3,0]);
  geometry.computeVertexNormals();
  return geometry;
}

function alignScapula(node, socket, acromion, frame, elbow, span, sign) {
  node.visible=Boolean(acromion && frame && span>0);
  if (!node.visible) return;
  const direction=finite(elbow) ? trace(socket,elbow).normalize() : null;
  const lift=direction ? ease((direction.dot(frame.y)+.866)/1.366) : 0;
  const reach=direction ? ease(direction.dot(frame.z)) : 0;
  // Estimated scapular motion about the fitted AC point. Rotate one blade
  // per side to preserve its outline as the humerus lifts and reaches.
  const turn = (medial, superior, anterior) => frame.x.clone().multiplyScalar(sign * medial * span)
    .addScaledVector(frame.y, superior * span).addScaledVector(frame.z, anterior * span)
    .applyAxisAngle(frame.z, sign * .30 * lift).applyAxisAngle(frame.x, -.12 * lift)
    .applyAxisAngle(frame.y, sign * .095 * reach);
  const along=turn(-.255,-.054,-.10), down=turn(-.271,-.405,-.124);
  const normal=vector().crossVectors(along,down).normalize().multiplyScalar(span*.024);
  node.matrix.makeBasis(along,down,normal).setPosition(acromion);
  node.matrixWorldNeedsUpdate=true;
}

function updateBody(body, points, shoulders, display, span, layers) {
  const valid = slot => display && finite(points?.[slot]) ? points[slot] : null;
  const left = valid(11), right = valid(12), lp = valid(23), rp = valid(24);
  const shoulder = left && right ? between(left, right, .5) : null;
  const hips = lp && rp ? between(lp, rp, .5) : null;
  const armSpan = span > 0 ? span : left && right ? left.distanceTo(right) : 0;
  const frame=thoraxFrame(left,right,hips);
  const forward=frame?.z || FRONT;
  // Keep the earlier distal orientation guide so the change in the thorax
  // basis does not rotate the radius, ulna, or their hand insertions.
  const armFrame=shoulder && bodyFrame(trace(right,left),hips ? trace(hips,shoulder) : Y);
  const sternum=frame && shoulder.clone().addScaledVector(frame.y,armSpan*SHOULDER_FIT.sternalVertical)
    .addScaledVector(forward,armSpan*SHOULDER_FIT.sternalSagittal);
  if (layers.bones) {
    place(body.center.spine, hips, shoulder, armSpan * .053, .78);
    const trunkCenter = sternum && (hips ? between(hips, shoulder, .57).addScaledVector(forward, armSpan * .091)
      : sternum.clone().addScaledVector(frame.y, -armSpan * .34));
    place(body.center.sternum, trunkCenter, sternum, armSpan * .045, .62);
    place(body.center.pelvis, lp, rp, armSpan * .085, .81);
  }
  body.sides.forEach((nodes, side) => {
    const a = valid(11+side), elbow = valid(13+side), hip = valid(23+side);
    const knee = valid(25+side), ankle = valid(27+side), toe = valid(31+side);
    const socket=display && frame && finite(shoulders[side]) ? shoulders[side] : null;
    const sign=side===0 ? 1 : -1;
    const acromion=socket?.clone().addScaledVector(frame.x,sign*armSpan*SHOULDER_FIT.acromionLateral)
      .addScaledVector(frame.y,armSpan*SHOULDER_FIT.acromionVertical)
      .addScaledVector(forward,armSpan*SHOULDER_FIT.acromionSagittal);
    if (layers.bones) {
      const medial=sternum?.clone().addScaledVector(frame.x,sign*armSpan*SHOULDER_FIT.sternalLateral);
      place(nodes.clavicle, medial, acromion || a, armSpan * .029, .81);
      alignScapula(nodes.scapula,socket,acromion,frame,elbow,armSpan,sign);
      place(nodes.glenoide,acromion,socket,armSpan*.025,.79);
      place(nodes.femur, hip, knee, armSpan * .061, .84);
      place(nodes.shin, knee, ankle, armSpan * .049, .82);
      place(nodes.foot, ankle, toe, armSpan * .033, .69);
    }
    if (layers.muscles) {
      const joint=socket || a;
      place(nodes.deltoid, acromion || a?.clone().addScaledVector(forward,-armSpan*.039),
        joint && elbow ? between(joint,elbow,.39) : null,
        armSpan * .061, .73);
      place(nodes.pectoral, hips && shoulder ? between(hips, shoulder, .74).addScaledVector(forward, armSpan * .097) : null,
        joint?.clone().addScaledVector(forward, armSpan*.052), armSpan * .071, .47);
      place(nodes.quadriceps, hip?.clone().addScaledVector(forward, armSpan*.103), knee?.clone().addScaledVector(forward,armSpan*.038),
        armSpan * .101, .78);
      place(nodes.calf, knee && ankle ? between(knee, ankle, .15).addScaledVector(forward, -armSpan*.077) : null,
        knee && ankle ? between(knee, ankle, .82).addScaledVector(forward, -armSpan*.045) : null, armSpan * .071, .77);
    }
    if (layers.tendons) place(nodes.achilles, knee && ankle ? between(knee, ankle, .69).addScaledVector(forward,-armSpan*.05) : null,
      ankle?.clone().addScaledVector(forward,-armSpan*.030), armSpan * .014, .65);
  });
  return {forward:armFrame?.z || FRONT, span:armSpan};
}

/**
 * Pose the optional MANUS-inspired anatomy on the existing Avatar scene.
 * `arms` and `hands` should already be filtered to the displayed region. The
 * optional `points` use the corrected H553 index layout for axial/leg anatomy.
 * This is an articulated visualization; it neither fills missing points nor
 * estimates medical anatomy from a video.
 */
export function createAvatar2Anatomy(parent) {
  const group = new THREE.Group();
  group.name = 'Anatomía · Avatar 2.0';
  group.visible = false;
  parent.add(group);
  const layers = {bones:false, muscles:false, tendons:false};
  const groups = {};
  let model;

  function initialize() {
    const geoms = {...Object.fromEntries(Object.entries(shafts).map(([name, profile]) => [name, lathe(profile)])),
      belly: lathe(belly), rod: new THREE.CylinderGeometry(1,1,1,8), carpal:new THREE.SphereGeometry(1,12,8),
      scapula:scapulaGeometry()};
    const materials = {};
    const names = {bones:'Huesos', muscles:'Músculos', tendons:'Tendones'};
    for (const [key, color] of Object.entries(layerColors)) {
      const subgroup = groups[key] = new THREE.Group();
      subgroup.name = names[key];
      group.add(subgroup);
      const mat = materials[key] = new THREE.MeshStandardMaterial({name:names[key], color, roughness:.74,
        depthTest:false, depthWrite:false, transparent:true, opacity:key === 'bones' ? .91 : .68});
      mat.userData.anatomyLayer = key;
    }
    materials.scapula=materials.bones.clone();
    materials.scapula.opacity=.50;
    const make = (key, shape, name) => mesh(groups[key], shape === 'elbow-route'
      ? (geoms[name] = wristRouteGeometry(1, elbowIntervals)) : geoms[shape], shape==='scapula' ? materials.scapula : materials[key], name);
    const labels = ['izq.', 'der.'];
    const arms = labels.map(label => armAnatomy(label, make));
    const hands = labels.map(label => handAnatomy(label, make));
    const body = bodyAnatomy(make);
    const routes = labels.map(label => Object.fromEntries(Object.entries(routeProfiles).map(([key, profile]) => {
      const name = `${profile.name} ${label}`;
      const geometry = geoms[name] = wristRouteGeometry();
      return [key, mesh(groups.tendons, geometry, materials.tendons, name)];
    })));
    return {arms, hands, body, routes, geoms, materials};
  }

  function setLayers(next = {}) {
    for (const key of Object.keys(layers)) if (key in next) layers[key] = Boolean(next[key]);
    group.visible = isBody(layers);
    if (group.visible) model ??= initialize();
    for (const key of Object.keys(groups)) groups[key].visible = layers[key];
  }

  return {group, setLayers,
    update({arms = [], shoulders = [], hands = [], points, span, body = Boolean(points)} = {}) {
      if (!group.visible) return;
      const profile = updateBody(model.body, points, shoulders, body, span, layers);
      const bases = model.hands.map((_, side) => palmBasis(hands[side]));
      const forearms = model.arms.map((arm, side) => updateArm(arm,arms[side],body ? shoulders[side] : null,
        bases[side],profile.span,profile.forward,layers,side));
      model.hands.forEach((hand, side) => updateHand(hand, hands[side], bases[side], layers, profile.span * .20, side,
        forearms[side], model.routes[side]));
    },
    dispose() {
      if (model) {
        for (const geometry of Object.values(model.geoms)) geometry.dispose();
        for (const material of Object.values(model.materials)) material.dispose();
      }
      group.removeFromParent();
    },
  };
}
