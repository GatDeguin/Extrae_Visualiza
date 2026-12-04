import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {irisPigment, mountBlenderDeformer, mountBlenderDetails, readBlenderDetails} from '../visualization_tools/lsa_tensor_studio/web/avatar-blender.js';
import {BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';

const GLB = new URL('../visualization_tools/lsa_tensor_studio/web/assets/avatar-blender.glb', import.meta.url);
const file = await readFile(GLB);
const parts = await readBlenderDetails(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const section = level => ({
  center: new Vector3(0, level, 0),
  across: new Vector3(1, 0, 0),
  axis: new Vector3(0, 0, 1),
});

function mount(name, limits, flipWinding = false) {
  const group = new Group();
  const fallback = new Mesh();
  group.add(fallback);
  const part = mountBlenderDeformer(parts.get(name), fallback, limits, flipWinding);
  return {part, geometry: group.children[1].geometry, mesh: group.children[1], fallback};
}

test('nail instancing preserves each hand layer and omits a missing fingertip after seeking', () => {
  const hands = [new Group(), new Group()];
  const anchors = hands.map(hand => Array.from({length: 5}, (_, index) => {
    const nail = new Mesh();
    nail.position.x = index;
    hand.add(nail);
    return nail;
  }));
  const rig = mountBlenderDetails(parts, anchors.flat().map(anchor => ({part: 'Nail', anchor})));
  rig.sync();
  const meshes = hands.map(hand => hand.getObjectByName('Blender Nail'));
  assert(meshes.every(mesh => mesh.isInstancedMesh && mesh.count === 5));
  anchors[0][0].visible = false;
  anchors[0][2].position.x = 8;
  rig.sync();
  const pose = new Matrix4();
  meshes[0].getMatrixAt(1, pose);
  assert.equal(pose.elements[12], 8);
  assert.deepEqual(meshes.map(mesh => mesh.count), [4, 5]);
  anchors[0][0].visible = true;
  rig.sync();
  assert.equal(meshes[0].count, 5);
  rig.dispose();
});

test('does not bridge unavailable digit segments with old positions', () => {
  const {part, geometry, mesh, fallback} = mount('Index', [-0.375, 3]);
  assert.equal(part.sync(part.levels.map(section), 1), true);
  const complete = geometry.drawRange.count;
  assert.equal(fallback.layers.mask, 0);
  assert.equal(part.sync(part.levels.map(level => level >= 1 && level < 2 ? null : section(level)), 1), true);
  assert(geometry.drawRange.count < complete);
  const index = geometry.index.array;
  const positions = geometry.attributes.position;
  for (let i = 0; i < geometry.drawRange.count; i += 3) {
    const levels = [0, 1, 2].map(offset => positions.getY(index[i + offset]));
    assert(levels.every(level => level < 1) || levels.every(level => level >= 2));
  }
  assert.equal(part.sync([], 0), false);
  assert.equal(mesh.visible, false);
  assert.equal(fallback.layers.mask, 1);
});

test('opens the palm cuff only when the forearm is attached', () => {
  const {part, geometry} = mount('Palm', [0, 1]);
  const poses = part.levels.map(section);
  part.sync(poses, 1);
  const capped = geometry.drawRange.count;
  part.sync(poses, 1, true);
  assert.equal(capped - geometry.drawRange.count, 36 * 3);
  part.sync(poses, 1);
  assert.equal(geometry.drawRange.count, capped);
});

test('reuses stable indices and matches Three smooth normals after warp, masking and cuff changes', () => {
  const {part, geometry} = mount('Palm', [0, 1], true);
  const original = geometry.index.array.slice();
  const template = geometry.attributes.position.clone();
  const levels = Array.from({length: template.count}, (_, vertex) =>
    Math.round(template.getY(vertex) * 10000) / 10000);
  let previousCount = 0;
  const frames = [
    {gap: -1, open: false, changed: false},
    {gap: 4, open: true, changed: true},
    {gap: 5, open: true, changed: true},
    {gap: 5, open: true, changed: false},
    {gap: 5, open: false, changed: true},
    {gap: -1, open: false, changed: true},
  ];
  for (const [frame, {gap, open, changed}] of frames.entries()) {
    const missing = part.levels[gap];
    const poses = part.levels.map(level => level === missing ? null : ({
      ...section(level),
      warp: (x, z) => new Vector3(0, x * level * frame * 0.02, (x * x + z) * level),
    }));
    const version = geometry.index.version;
    const scale = 0.7;
    assert(part.sync(poses, scale, open));
    assert.equal(geometry.index.version, version + Number(changed));
    const expected = [];
    for (let i = 0; i < original.length; i += 3) {
      const triangle = original.subarray(i, i + 3);
      if (triangle.some(vertex => levels[vertex] === missing)) continue;
      if (open && triangle.every(vertex => levels[vertex] === part.levels[0])) continue;
      expected.push(...triangle);
    }
    assert.equal(geometry.drawRange.count, expected.length);
    if (frame === 2) assert.equal(expected.length, previousCount);
    previousCount = expected.length;
    assert.deepEqual(Array.from(geometry.index.array.subarray(0, expected.length)), expected);

    const reference = new BufferGeometry();
    reference.setAttribute('position', geometry.attributes.position);
    reference.setIndex(new BufferAttribute(Uint32Array.from(expected), 1));
    reference.computeVertexNormals();
    assert.deepEqual(geometry.attributes.normal.array, reference.attributes.normal.array);
    reference.dispose();
    for (let v = 0; v < template.count; v++) {
      if (levels[v] === missing) continue;
      const x = template.getX(v), z = template.getZ(v), level = levels[v];
      assert.equal(geometry.attributes.position.getY(v), Math.fround(level + x * level * frame * 0.02));
      assert.equal(geometry.attributes.position.getZ(v), Math.fround(z * scale + (x * x + z) * level));
    }
  }
});

test('samples every angular and radial band of the Blender iris', () => {
  const texture = irisPigment(parts.get('Iris'));
  assert(texture);
  assert.equal(texture.image.width, 96);
  assert.equal(texture.image.height, 18);
  const pixels = texture.image.data;
  for (let i = 3; i < pixels.length; i += 4) assert.equal(pixels[i], 255);
  assert(pixels[(96 * 16) * 4] < pixels[(96 * 9) * 4]);
  texture.dispose();
});
