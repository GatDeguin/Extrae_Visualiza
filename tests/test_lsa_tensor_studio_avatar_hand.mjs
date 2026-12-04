import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {readBlenderDetails, mountBlenderDeformer, DIGIT_PARTS} from '../visualization_tools/lsa_tensor_studio/web/avatar-blender.js';
import {connectedDigit, fingerFrames, fitBlenderArm, fitBlenderPalm, fitDigitRoot, longFingerDorsal, palmAxes, thumbDorsal} from '../visualization_tools/lsa_tensor_studio/web/model3d.js';
import {Group, Mesh, Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';

const root = new URL('../visualization_tools/lsa_tensor_studio/web/assets/avatar-blender.glb', import.meta.url);
const file = await readFile(root);
const parts = await readBlenderDetails(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const v = (x, y, z) => new Vector3(x, y, z);
const n = v(0, 0, 1);

function mount(name, limits, flip = false) {
  const group = new Group(), fallback = new Mesh();
  group.add(fallback);
  const handle = mountBlenderDeformer(parts.get(name), fallback, limits, flip);
  return {handle, rest: parts.get(name).geometry.attributes.position, posed: group.children[1].geometry.attributes.position};
}

test('cupping preserves transverse hand size while a missing or noisy inner knuckle stays bounded', () => {
  const hand = [];
  hand[0]=v(0,0,0); hand[5]=v(1,2.3,0); hand[9]=v(0,2.4,0);
  hand[13]=v(-.5,2.2,0); hand[17]=v(-1,2,0);
  const flat=palmAxes(hand).width;
  hand[13].z=.32;
  assert(palmAxes(hand).width>flat);
  hand[13].z=4;
  assert(Math.abs(palmAxes(hand).width-1.14*flat)<1e-7);
  hand[13]=null;
  assert(Math.abs(palmAxes(hand).width-flat)<1e-7);
});

test('the distal forearm reaches the hand-sized ellipse during pronation', () => {
  const arm=mount('Arm',[.38,2]), palm=mount('Palm',[0,1]);
  const joints=[v(-.05,0,0),v(0,.5,0),v(0,1,0)];
  const radial=v(.6,0,.8);
  const cuff=fitBlenderArm({arm:arm.handle},joints,1,null,{across:radial,width:.16},palm.handle.wristRadii);
  assert(cuff.across.dot(radial)>.999);
  for(const [i,r] of cuff.radii.entries()) assert(Math.abs(r-.16*palm.handle.wristRadii[i])<1e-7);
  for(let i=0;i<arm.rest.count;i++) {
    if(Math.abs(arm.rest.getY(i)-2)>1e-6) continue;
    const p=new Vector3().fromBufferAttribute(arm.posed,i).sub(cuff.center);
    const q=(p.dot(cuff.across)/cuff.radii[0])**2+(p.dot(cuff.axis)/cuff.radii[1])**2;
    assert(Math.abs(q-1)<1e-5);
  }
});

test('forearm close-up uses the complete avatar wrist and only draws its distal triangles',()=>{
  const {handle,rest,posed}=mount('Arm',[.38,2]), palm=mount('Palm',[0,1]);
  const joints=[v(-.1,0,0),v(.15,.5,.15),v(.31,.87,-.06)];
  const axes={across:v(.7,0,.71).normalize(),width:.16};
  const details={arm:handle};
  const full=fitBlenderArm(details,joints,1,null,axes,palm.handle.wristRadii);
  const wrist=posed.array.slice(), geometry=handle.object.geometry;
  const fullCount=geometry.drawRange.count;
  const close=fitBlenderArm(details,joints,1,null,axes,palm.handle.wristRadii,1.72);
  assert(close.center.distanceTo(full.center)<1e-8 && close.axis.distanceTo(full.axis)<1e-8);
  assert(geometry.drawRange.count>0 && geometry.drawRange.count<fullCount/3);
  for(const i of geometry.index.array.subarray(0,geometry.drawRange.count)){
    assert(rest.getY(i)>1.719);
    assert.equal(posed.getX(i),wrist[i*3]);
    assert.equal(posed.getY(i),wrist[i*3+1]);
    assert.equal(posed.getZ(i),wrist[i*3+2]);
  }
  fitBlenderArm(details,joints,1,null,axes,palm.handle.wristRadii);
  assert.equal(geometry.drawRange.count,fullCount);
});

test('Blender palm, thumb eminence and knuckle lobes form one closed, consistently wound skin', () => {
  const {geometry} = parts.get('Palm');
  const positions = geometry.attributes.position;
  // glTF may duplicate a vertex for shading. Test the actual spatial edges.
  const keys = new Map();
  const ids = Array.from({length: positions.count}, (_, i) => {
    const key = [positions.getX(i), positions.getY(i), positions.getZ(i)].map(n => n.toFixed(6)).join(',');
    if (!keys.has(key)) keys.set(key, keys.size);
    return keys.get(key);
  });
  const edges = new Set();
  const neighbors = new Map();
  const indices = geometry.index.array;
  for (let i = 0; i < indices.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = ids[indices[i + j]], b = ids[indices[i + (j + 1) % 3]];
      assert.notEqual(a, b);
      assert(!edges.has(a + ',' + b));
      edges.add(a + ',' + b);
      if (!neighbors.has(a)) neighbors.set(a, []);
      neighbors.get(a).push(b);
    }
  }
  for (const [a, others] of neighbors) for (const b of others) assert(edges.has(b + ',' + a));
  const visited = new Set(), stack = [ids[indices[0]]];
  while (stack.length) {
    const a = stack.pop();
    if (visited.has(a)) continue;
    visited.add(a);
    stack.push(...neighbors.get(a));
  }
  assert.equal(visited.size, neighbors.size);
});

test('finger bones pass through the observed hinges, stay straight in midshaft and stop at missing joints', () => {
  const track = [v(0, -.18, 0), v(0, 0, 0), v(0, .42, 0), v(.01, .42, -.24), v(.02, .25, -.24)];
  const frames = fingerFrames(track, [-.375, 0, .5, 1, 1.5, 2, 2.5, 3], n);
  for (const [i, station] of [0, 1, 3, 5, 7].entries()) assert(frames[station].center.distanceTo(track[i]) < 1e-7);
  for (const [segment, station] of [2, 4, 6].entries()) {
    assert(frames[station].center.distanceTo(track[segment + 1].clone().lerp(track[segment + 2], .5)) < 1e-7);
    assert(Math.abs(frames[station].axis.dot(frames[station].tangent)) < 1e-7);
  }
  track[2] = null;
  const partial = fingerFrames(track, [0, .5, 1, 1.5, 2, 2.5, 3], n);
  assert.deepEqual(partial.map(Boolean), [true, false, false, false, true, true, true]);
});

test('measured thumb flexion turns the nail and pulp together with mirrored handedness', () => {
  const cmc = v(.2, .4, 0);
  const neutral = [cmc.clone().add(v(0, -.15, 0)), cmc, cmc.clone().add(v(0, .3, 0)),
    cmc.clone().add(v(0, .55, 0)), cmc.clone().add(v(0, .72, 0))];
  const mirrored = p => v(-p.x, p.y, p.z);
  const pose = (track, side) => {
    const reference = thumbDorsal(track, {across: v(side ? -1 : 1, 0, 0)}, n, side);
    return fingerFrames(track, [-.375, 0, .5, 1, 1.5, 2, 2.625, 3], reference);
  };
  const straight = pose(neutral, 0);
  for (const direction of [v(-1, 0, 0), v(0, 0, -1)]) {
    const track = [...neutral.slice(0, 4), neutral[3].clone().addScaledVector(direction, .16)];
    const left = pose(track, 0), right = pose(track.map(mirrored), 1);
    const outward = direction.clone().negate();
    assert(left[2].axis.dot(outward) > straight[2].axis.dot(outward) + .08);
    for (let i = 0; i < right.length; i++) {
      assert(left[i].axis.distanceTo(mirrored(right[i].axis)) < 1e-7);
      assert(left[i].center.distanceTo(mirrored(right[i].center)) < 1e-7);
    }
    assert(left[6].axis.dot(v(0, 1, 0)) > .90);
    assert(left[7].center.distanceTo(track[4]) < 1e-7);
  }
  const missingIp = neutral.slice();
  missingIp[3] = null;
  assert.deepEqual(pose(missingIp, 1).map(Boolean), [true, true, true, true, false, false, false, false]);
});

test('a fitted palm covers proximal skin while a missing palm restores the full observed digit', () => {
  const track = [v(0, -.15, 0), v(0, 0, 0), v(.1, .4, 0), v(.2, .54, -.2), v(.2, .52, -.39)];
  for (const [digit, name] of DIGIT_PARTS.entries()) {
    const {handle} = mount(name, [-.375, 3]);
    const frames = fingerFrames(track, handle.levels, n);
    const copy = frames.slice();
    const socket = parts.get(name).userData.handFit.socketLevel;
    assert.equal(socket,digit ? .125 : .75);
    fitDigitRoot(copy, handle.levels, digit, true, socket);
    assert.equal(handle.levels[copy.findIndex(Boolean)], socket);
    assert.equal(copy[handle.levels.indexOf(socket)], frames[handle.levels.indexOf(socket)]);
    assert(handle.sync(copy, 1));
    const detached = fingerFrames(track, handle.levels, n);
    fitDigitRoot(detached, handle.levels, digit, false);
    assert(detached.every(Boolean));
    assert(handle.sync(detached, 1));
  }
});

test('thumb opposition crosses the palm normal without flipping the nail on either hand',()=>{
  for (const sign of [1,-1]) {
    const axes={along:v(0,1,0),across:v(sign,0,0)};
    let previous;
    for(let step=-10;step<=10;step++) {
      const direction=v(sign*step*.002,0,1).normalize();
      const track=[0,.15,.49,.75,.94].map(t=>direction.clone().multiplyScalar(t));
      const result=thumbDorsal(track,axes,n,sign===1 ? 0 : 1);
      assert(Math.abs(result.dot(direction))<1e-7);
      if(previous) assert(previous.dot(result)>.999);
      previous=result;
    }
  }
});

test('an observed distal point beyond a missing PIP stays available as data and has no floating skin or nail', () => {
  const root = v(.1, .5, 0), dip = v(.11, .73, -.25), tip = v(.12, .71, -.36);
  const observed = [root,null,dip,tip];
  const drawable = connectedDigit(observed);
  assert.deepEqual(drawable, [root,null,null,null]);
  assert.deepEqual(observed, [root,null,dip,tip]);
  assert.equal(fingerFrames([null,...drawable], [2.625], n)[0], null);
});

test('the four knuckle collars and thumb cuff sit inside their posed digits on both hands', () => {
  for (const side of [0, 1]) {
    const sign = side === 0 ? 1 : -1;
    const normal = n.clone().multiplyScalar(sign);
    const axes = {width: 1, across: v(1, 0, 0), along: v(0, 1, 0)};
    const hand = [v(0, 0, 0)];
    const sockets = [];
    const rims = [];
    for (const [digit, name] of DIGIT_PARTS.entries()) {
      const root = digit === 0 ? v(.27, .41, -.03) : v(.5 - (digit - 1) / 3, .88 + .16 * Math.sin(digit), .11 * Math.cos(digit));
      const proximal = digit === 0 ? v(.42, .70, -.28) : root.clone().add(v(.03 * digit, .18, -.32));
      const track = [root.clone().lerp(hand[0], .25), root, proximal,
        proximal.clone().add(v(.025, -.12, -.16)), proximal.clone().add(v(.035, -.28, -.13))];
      hand.push(...track.slice(1));
      const {handle, rest, posed} = mount(name, [-.375, 3],side===1);
      const levels = handle.levels;
      const station = parts.get(name).userData.handFit.socketLevel;
      const frames=fingerFrames(track,levels,normal);
      const socket=frames[levels.indexOf(station)];
      sockets.push(socket);
      fitDigitRoot(frames,levels,digit,true,station);
      handle.sync(frames,1);
      for (let i=0;i<rest.count;i++) {
        if (Math.abs(rest.getY(i)-station)>1e-5) continue;
        const expected=socket.center.clone().addScaledVector(socket.across,sign*rest.getX(i))
          .addScaledVector(socket.axis,rest.getZ(i));
        assert(expected.distanceTo(new Vector3().fromBufferAttribute(posed,i))<1e-6);
      }
      const ring = Array.from({length: rest.count}, (_, i) => i).filter(i => Math.abs(rest.getY(i) - station) < 1e-5)
        .map(i => [rest.getX(i), rest.getZ(i)]).sort((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
      rims.push(ring);
    }
    const {handle, rest, posed} = mount('Palm', [0, 1], side === 1);
    const wristFrame = {span: 4, radii: [.27,.18], across: v(.8, .6, 0), axis: v(0, 0, 1)};
    assert(fitBlenderPalm(handle, hand, axes, normal, wristFrame, side, sockets));
    const counts = [0, 0, 0, 0, 0];
    for (let i = 0; i < rest.count; i++) {
      const x = rest.getX(i), y = rest.getY(i), z = rest.getZ(i);
      if (y === 0) {
        const expected = wristFrame.across.clone().multiplyScalar(x*wristFrame.radii[0]/handle.wristRadii[0])
          .addScaledVector(wristFrame.axis, z*wristFrame.radii[1]/handle.wristRadii[1]*sign);
        assert(v(posed.getX(i), posed.getY(i), posed.getZ(i)).distanceTo(expected) < 1e-6);
      }
      const isThumb = x > .65 && Math.abs(.868 * (x - .70) + .497 * (y - .58)) < .0005;
      if (!isThumb && Math.abs(y - 1) > .0001) continue;
      const digit = isThumb ? 0 : 4 - Math.round((x + .5) * 3);
      const offset = v(posed.getX(i), posed.getY(i), posed.getZ(i)).sub(sockets[digit].center);
      assert(Math.abs(offset.dot(sockets[digit].tangent)) < .001);
      const radial = sign*offset.dot(sockets[digit].across), depth = offset.dot(sockets[digit].axis);
      let fraction = 0;
      const ring = rims[digit];
      for (const [j, a] of ring.entries()) {
        const b = ring[(j + 1) % ring.length];
        const cross = a[0] * b[1] - a[1] * b[0];
        if (cross > 1e-10) fraction = Math.max(fraction, (radial * (b[1] - a[1]) - depth * (b[0] - a[0])) / cross);
      }
      assert(fraction < 1.007, `collar ${digit} outside skin, fraction ${fraction}`);
      if (handle.uv) {
        assert(fraction > .998, `side ${side} collar ${digit} vertex ${i}, fraction ${fraction}`);
        assert(ring.some(([x,z]) => Math.hypot(x - radial, z - depth) < .0002));
      }
      counts[digit]++;
    }
    assert(counts.every(value => value >= 6));
  }
});

test('long fingers use the observed flexion plane symmetrically and keep their resting orientation in extension',()=>{
  const track=[v(0,-.2,0),v(0,0,0),v(0,.45,0),v(.17,.61,-.22),v(.25,.58,-.34)];
  const flip=p=>v(-p.x,p.y,p.z);
  const turned=longFingerDorsal(track,n);
  assert(turned.x<-.15 && turned.z>.75);
  assert(turned.distanceTo(flip(longFingerDorsal(track.map(flip),n)))<1e-7);
  const open=[...track.slice(0,3),v(0,.68,0),v(0,.85,0)];
  assert.equal(longFingerDorsal(open,n),n);
  assert.equal(longFingerDorsal([null,...track.slice(1)],n),n);
});
