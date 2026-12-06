import {Ray, Vector3} from './vendor/three/three.module.min.js';
import {updateSmoothNormals} from './avatar-materials.js';

const CONTACT_LEVEL = 0;
const BLEND_LEVEL = .0333;
const RIM_SAMPLES = 52;
const MAX_TRAVEL = .025;
const TARGET_MARGIN = -.004;
const SHOULDER_BLEND = .42;

function groupRings(template) {
  const levels = new Map();
  for (let i = 0; i < template.count; i++) {
    const level = Math.round(template.getY(i) * 1e4) / 1e4;
    const x = template.getX(i);
    const z = template.getZ(i);
    if (!levels.has(level)) levels.set(level, new Map());
    const ring = levels.get(level);
    const key = `${Math.round(x * 1e6)}:${Math.round(z * 1e6)}`;
    if (!ring.has(key)) ring.set(key, {x, z, vertices: []});
    ring.get(key).vertices.push(i);
  }
  return new Map([...levels].sort(([a], [b]) => a - b)
    .map(([level, ring]) => [level, [...ring.values()]]));
}

function orderByAngle(ring) {
  const extent = axis => Math.max(...ring.map(point => Math.abs(point[axis])));
  const xRadius = extent('x'), zRadius = extent('z');
  return ring.map(point => ({
    ...point, angle: Math.atan2(point.x / xRadius, point.z / zRadius),
  })).sort((a, b) => a.angle - b.angle);
}

function angularLinks(rim, blend) {
  return blend.map(point => {
    const next = rim.findIndex(other => other.angle >= point.angle);
    const right = next < 0 ? 0 : next;
    const left = (right + rim.length - 1) % rim.length;
    const start = rim[left].angle;
    const end = rim[right].angle + (right < left ? 2 * Math.PI : 0);
    const angle = point.angle + (point.angle < start ? 2 * Math.PI : 0);
    return {right, left, amount: (angle - start) / (end - start)};
  });
}

function planeOrigin(centers, heights, height, origin) {
  for (let i = 1; i < centers.length; i++) {
    const low = heights[i - 1], high = heights[i];
    if (high > low && low <= height && height <= high) {
      return origin.copy(centers[i - 1]).lerp(centers[i], (height - low) / (high - low));
    }
  }
  return null;
}

function faceNormal(positions, face, u, v, out) {
  const {a, b, c} = face;
  u.set(positions[c] - positions[b], positions[c + 1] - positions[b + 1], positions[c + 2] - positions[b + 2]);
  v.set(positions[a] - positions[b], positions[a + 1] - positions[b + 1], positions[a + 2] - positions[b + 2]);
  return out.crossVectors(u, v);
}

function createClothPatch(geometry, rim, blend) {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const indices = geometry.getIndex().array;
  const links = angularLinks(rim, blend);
  const affected = [...rim, ...blend].flatMap(point => point.vertices);
  const moves = new Map(affected.map(id => [id, {offset: id * 3, original: new Vector3(), delta: new Vector3()}]));
  const faces = [];
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.subarray(i, i + 3);
    if (moves.has(a) || moves.has(b) || moves.has(c)) {
      faces.push({a: a * 3, b: b * 3, c: c * 3, before: new Vector3()});
    }
  }
  const u = new Vector3(), v = new Vector3(), after = new Vector3();
  const rimCount = rim.length;
  const touched = [...moves.values()];
  return (deltas, limit) => {
    if (geometry.drawRange.start !== 0 || geometry.drawRange.count !== indices.length) return false;
    if (!deltas.some(delta => delta.lengthSq() > 1e-16)) return false;
    const positions = position.array;
    for (const [i, point] of [...rim, ...blend].entries()) {
      const link = links[i - rimCount];
      for (const id of point.vertices) {
        const move = moves.get(id);
        move.original.fromArray(positions, move.offset);
        if (link) {
          move.delta.copy(deltas[link.left]).lerp(deltas[link.right], link.amount).multiplyScalar(SHOULDER_BLEND);
        } else move.delta.copy(deltas[i]);
        move.delta.clampLength(0, limit);
      }
    }
    for (const face of faces) faceNormal(positions, face, u, v, face.before);
    // Reduce every offset together if a strong tilt would turn over a triangle.
    for (const strength of [1, .75, .5, .25, 0]) {
      for (const {offset, original, delta} of touched) {
        u.copy(original).addScaledVector(delta, strength).toArray(positions, offset);
      }
      if (strength === 0) return false;
      const folded = faces.some(face => {
        const area = face.before.lengthSq();
        if (area <= 1e-18) return false;
        faceNormal(positions, face, u, v, after);
        return after.dot(face.before) <= 0 || after.lengthSq() < area * .01;
      });
      if (folded) continue;
      updateSmoothNormals(positions, normal.array, indices, geometry.drawRange.count);
      position.needsUpdate = normal.needsUpdate = true;
      return true;
    }
    return false;
  };
}

function createNeckProbe(geometry, groups) {
  const position = geometry.getAttribute('position');
  const indices = geometry.getIndex().array;
  const points = Array.from({length: position.count}, () => new Vector3());
  const heights = new Float64Array(points.length);
  const centers = groups.map(() => new Vector3());
  const centerHeights = new Float64Array(groups.length);
  const minima = new Float64Array(indices.length / 3);
  const maxima = new Float64Array(indices.length / 3);
  const active = new Uint32Array(minima.length);
  const ray = new Ray(), target = new Vector3();
  let usable = 0;
  return {
    prepare(up, low, high) {
      if (geometry.drawRange.start !== 0 || geometry.drawRange.count !== indices.length) return false;
      for (let i = 0; i < points.length; i++) {
        points[i].fromBufferAttribute(position, i);
        heights[i] = points[i].dot(up);
      }
      for (const [i, group] of groups.entries()) {
        const center = centers[i].set(0, 0, 0);
        for (const point of group) center.add(points[point.vertices[0]]);
        centerHeights[i] = center.divideScalar(group.length).dot(up);
      }
      usable = 0;
      for (let tri = 0; tri < minima.length; tri++) {
        const a = heights[indices[3 * tri]], b = heights[indices[3 * tri + 1]], c = heights[indices[3 * tri + 2]];
        minima[tri] = Math.min(a, b, c);
        maxima[tri] = Math.max(a, b, c);
        if (minima[tri] <= high && maxima[tri] >= low) active[usable++] = tri;
      }
      return usable > 0;
    },
    margin(vertex, height, direction) {
      if (!planeOrigin(centers, centerHeights, height, ray.origin)) return null;
      direction.subVectors(vertex, ray.origin);
      const radius = direction.length();
      if (!(radius > 1e-8)) return null;
      ray.direction.copy(direction.divideScalar(radius));
      let skin = Infinity;
      for (let i = 0; i < usable; i++) {
        const tri = active[i];
        if (height < minima[tri] - 1e-8 || height > maxima[tri] + 1e-8) continue;
        const a = indices[3 * tri], b = indices[3 * tri + 1], c = indices[3 * tri + 2];
        if (ray.intersectTriangle(points[a], points[b], points[c], false, target)) {
          skin = Math.min(skin, ray.origin.distanceTo(target));
        }
      }
      return Number.isFinite(skin) ? radius - skin : null;
    },
  };
}

// Every call starts from two freshly evaluated parts. No capture or skin data
// is rewritten, so the contact depends only on the geometry of the same frame.
export function createCollarFit(torso, neck) {
  if (!torso?.template || !neck?.template) return null;
  const clothGeometry = torso.object.geometry;
  const neckGeometry = neck.object.geometry;
  if (!clothGeometry.getIndex() || !neckGeometry.getIndex()) return null;
  const rings = groupRings(torso.template);
  const contact = rings.get(CONTACT_LEVEL), transition = rings.get(BLEND_LEVEL);
  const skinRings = [...groupRings(neck.template).values()];
  if (contact?.length !== RIM_SAMPLES || transition?.length !== RIM_SAMPLES ||
      skinRings.length < 2 || !clothGeometry.hasAttribute('normal')) return null;
  const rim = orderByAngle(contact);
  const apply = createClothPatch(clothGeometry, rim, orderByAngle(transition));
  const probe = createNeckProbe(neckGeometry, skinRings);
  const vertex = new Vector3();
  const points = rim.map(() => new Vector3());
  const travel = rim.map(() => new Vector3());
  const smooth = rim.map(() => new Vector3());
  const heights = new Float64Array(rim.length);
  return (chest, span) => {
    if (!torso.object.visible || !neck.object.visible || !chest?.y || !Number.isFinite(span) || span < 1e-5) return false;
    const position = clothGeometry.getAttribute('position');
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < rim.length; i++) {
      points[i].fromBufferAttribute(position, rim[i].vertices[0]);
      const h = heights[i] = points[i].dot(chest.y);
      low = Math.min(low, h); high = Math.max(high, h);
    }
    if (!probe.prepare(chest.y, low, high)) return false;
    const limit = MAX_TRAVEL * span, clearance = TARGET_MARGIN * span;
    for (let i = 0; i < rim.length; i++) {
      const margin = probe.margin(points[i], heights[i], vertex);
      if (margin === null) return false;
      const amount = Math.max(-limit, Math.min(limit, clearance - margin));
      travel[i].copy(vertex).multiplyScalar(amount);
    }
    for (let i = 0; i < rim.length; i++) {
      const left = (i + rim.length - 1) % rim.length, right = (i + 1) % rim.length;
      smooth[i].copy(travel[i]).multiplyScalar(.84).addScaledVector(travel[left], .08).addScaledVector(travel[right], .08);
    }
    return apply(smooth, limit);
  };
}
