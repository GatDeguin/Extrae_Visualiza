import {MathUtils, Matrix4, Quaternion, Vector3} from './vendor/three/three.module.min.js';

const offsets = [511, 532];
const forward = new Vector3(0, 1, 0);
const point = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) ? new Vector3(...p) : null;
const mix = (a, b, t) => a + (b - a) * t;

/** Apply a derivative in the common projected scene. Preserve raw overlays and masks. */
export function applyHandMotion(frame, positions) {
  const hands = frame?.hand_motion ?? [null, null];
  if (!hands.some(Boolean)) return {positions, hands};
  const rendered = positions.slice();
  for (const [side, hand] of hands.entries()) {
    if (!hand) continue;
    for (let i = 0; i < 21; i++) rendered[offsets[side] + i] = point(hand.points[i]);
  }
  return {positions: rendered, hands};
}

export function palmBasis(p) {
  if (![0, 5, 9, 17].every(i => p[i])) return null;
  const y = p[9].clone().sub(p[0]).normalize();
  const x = p[5].clone().sub(p[17]);
  x.addScaledVector(y, -x.dot(y)).normalize();
  if (x.lengthSq() < .5 || y.lengthSq() < .5) return null;
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, x.clone().cross(y)));
}

function localRotation(parent, origin, distal) {
  const direction = distal.clone().sub(origin);
  if (direction.lengthSq() < 1e-14) return null;
  direction.normalize().applyQuaternion(parent.clone().invert());
  return new Quaternion().setFromUnitVectors(forward, direction);
}

export function interpolateHandPoints(left, right, t) {
  const a = left.map(point), b = right.map(point);
  const result = Array(21).fill(null);
  const l = palmBasis(a), r = palmBasis(b);
  if (!a[0] || !b[0]) return result;
  const wrist = a[0].clone().lerp(b[0], t);
  result[0] = wrist.toArray();
  const basis = l && r ? l.clone().slerp(r, t) : new Quaternion();
  const la = l && r ? l : new Quaternion(), rb = l && r ? r : new Quaternion();
  const invL = la.clone().invert(), invR = rb.clone().invert();
  for (let root = 1; root <= 17; root += 4) {
    if (!a[root] || !b[root]) continue;
    const origin = a[root].clone().sub(a[0]).applyQuaternion(invL)
      .lerp(b[root].clone().sub(b[0]).applyQuaternion(invR), t).applyQuaternion(basis).add(wrist);
    result[root] = origin.toArray();
    const parentA = la.clone(), parentB = rb.clone(), posed = basis.clone();
    for (let i = root + 1; i < root + 4; i++) {
      if (!a[i] || !b[i]) break;
      const rotationA = localRotation(parentA, a[i-1], a[i]);
      const rotationB = localRotation(parentB, b[i-1], b[i]);
      if (!rotationA || !rotationB) break;
      posed.multiply(rotationA.clone().slerp(rotationB, t));
      parentA.multiply(rotationA);
      parentB.multiply(rotationB);
      const length = mix(a[i-1].distanceTo(a[i]), b[i-1].distanceTo(b[i]), t);
      origin.addScaledVector(forward.clone().applyQuaternion(posed), length);
      result[i] = origin.toArray();
    }
  }
  return result;
}

function sameContact(a, b) {
  return a.digit === b.digit && a.otherDigit === b.otherDigit && a.target === b.target;
}

/** Both endpoints belong to the same verified time support. Exact endpoints use source metadata. */
export function interpolateHandMotion(from, to, fraction) {
  if (!from || !to) return undefined;
  if (fraction <= 0) return from;
  if (fraction >= 1) return to;
  return from.map((a, side) => {
    const b = to[side];
    if (!a || !b) return null;
    // Keep a discrete transition on its physical source clock. Do not pull a
    // future contact onset (or its soft-tissue loading) into an earlier frame.
    const contacts = a.contacts.filter(c => c.phase !== 'release');
    const pressure = a.pressure.map((p, digit) => {
      const common = contacts.some(c => (c.digit === digit || (c.target === 'self' && c.otherDigit === digit))
        && b.contacts.some(d => d.phase !== 'release' && sameContact(c, d)));
      return common ? mix(p, b.pressure[digit], fraction) : p;
    });
    return {...a, points: interpolateHandPoints(a.points, b.points, fraction),
      inferred: a.inferred.map((flag, i) => flag || b.inferred[i]), contacts, pressure,
      opposition: mix(a.opposition, b.opposition, fraction),
      roll: a.roll.map((v, i) => mix(v, b.roll[i], fraction))};
  });
}

export function palmAxes(points, start = 0) {
  const [wrist, index, middle, pinky] = [0, 5, 9, 17].map(i => points[start+i]);
  if (!wrist || !index || !middle || !pinky) return null;
  const forward = middle.clone().sub(wrist);
  const across = index.clone().sub(pinky);
  const reference = forward.length();
  const chord = across.length();
  const along = forward.clone().normalize();
  across.addScaledVector(along, -across.dot(along));
  const projectedChord = across.length();
  across.normalize();
  const normal = across.clone().cross(along).normalize();
  // When the palm cups, the outer two MCPs approach each other. Estimate
  // the transverse arc through the inner knuckles, ignoring their stagger
  // along the hand. A single noisy MCP cannot inflate the whole hand.
  const ring = points[start+13];
  let scale = 1;
  if (ring && projectedChord > 1e-6) {
    const gap = (a,b) => Math.hypot((a.x-b.x)*across.x+(a.y-b.y)*across.y+(a.z-b.z)*across.z,
                                     (a.x-b.x)*normal.x+(a.y-b.y)*normal.y+(a.z-b.z)*normal.z);
    scale = MathUtils.clamp((gap(index,middle)+gap(middle,ring)+gap(ring,pinky))/projectedChord, 1, 1.14);
  }
  const width = Math.max(chord*scale, reference*.63);
  return normal.lengthSq() > 0.5 ? {normal, width, reference, along, across} : null;
}

// Both sides of the wrist share the normal of their common elliptical rim.
// Fade back to the actual geometric normals over the neighbouring stations.
export function wristNormals(part,wrist,arm) {
  if (!part.object || !wrist?.radii || !wrist.center) return null;
  const ring=part.wristNormalVertices ??= Array.from({length:part.template.count},(_,i)=>{
    const y=part.template.getY(i);
    const fade=arm ? (2-y)/.105 : y/.135;
    return fade<1 ? [i,1-MathUtils.smoothstep(fade,0,1)] : null;
  }).filter(Boolean);
  const positions=part.object.geometry.attributes.position, delta=new Vector3(), target=new Vector3();
  const [rx,rz]=wrist.radii;
  if (!(rx>1e-8 && rz>1e-8)) return null;
  return normals=>{
    for(const [i,w] of ring) {
      delta.fromBufferAttribute(positions,i).sub(wrist.center);
      target.copy(wrist.across).multiplyScalar(delta.dot(wrist.across)/(rx*rx))
        .addScaledVector(wrist.axis,delta.dot(wrist.axis)/(rz*rz));
      if (target.lengthSq()<1e-12) continue;
      target.normalize();
      delta.fromArray(normals,3*i).lerp(target,w).normalize().toArray(normals,3*i);
    }
  };
}
