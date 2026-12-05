import assert from 'node:assert/strict';
import test from 'node:test';
import {elbowCurve, fitCranium, projectFrame} from '../visualization_tools/lsa_tensor_studio/web/model3d.js';
import {Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';

function recording() {
  const frame = {
    width: 800, height: 800, xy: Array(553).fill(null), native_xyz: Array(553).fill(null),
    usable: Array(553).fill(false), world: {pose: [], hands: [[], []]},
  };
  function add(index, x, y, z, worldPoint) {
    frame.xy[index] = [x, y];
    frame.native_xyz[index] = [x, y, z];
    frame.usable[index] = true;
    if (!worldPoint) return;
    if (index < 33) frame.world.pose[index] = worldPoint;
    else frame.world.hands[Number(index >= 532)][(index - 511) % 21] = worldPoint;
  }
  for (const [side, sign] of [[0, 1], [1, -1]]) {
    add(11 + side, .5 + sign * .2, .4, 0, [sign * .2, 0, .1]);
    add(13 + side, .5 + sign * .25, .6, -.5, [sign * .25, .2, -.2]);
    add(15 + side, .5 + sign * .18, .55, -.8, [sign * .18, .15, -.35]);
    add(7 + side, .5 + sign * .07, .24, 0, [sign * .07, -.16, .08]);
    const wrist = 511 + 21 * side;
    add(wrist, .5 + sign * .18, .55, -.01, [0, 0, .02]);
    add(wrist + 5, .5 + sign * .19, .50, -.03, [sign * .01, -.05, -.01]);
  }
  add(33 + 234, .44, .24, .04);
  add(33 + 454, .56, .24, .04);
  add(33 + 1, .50, .24, -.05);
  return frame;
}

const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);

test('el cuerpo 2D conserva la relación de aspecto, excluye las máscaras y publica su espacio real',()=>{
  const f=recording();
  delete f.world;
  f.sample_aspect_num=2;f.sample_aspect_den=1;
  f.usable=Uint8Array.from(f.usable);
  f.usable[15]=0;
  f.native_valid=f.native_xyz.map(p=>p?[1,1,1]:[0,0,0]);
  f.native_valid[14][1]=0;
  f.native_valid[16][2]=0;
  const {positions,local}=projectFrame(f,'pose');
  assert.equal(local,false);
  near(positions[11].x,(f.xy[11][0]-.5)*2);
  near(positions[11].y,.5-f.xy[11][1]);
  assert.equal(positions[14],null);assert.equal(positions[15],null);
  near(positions[16].z,0);assert.equal(positions[511],null);
});

test('skull vault preserves the recorded face boundary while staying under the hair at the temples', () => {
  const z = new Vector3(0, 0, 1);
  const frame = {x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z};
  const center = new Vector3(.05, .07, -.44);
  const radii = new Vector3(.52, .57, .59);
  const model = {steps: 12}, face = [];
  face[10] = new Vector3(0, .5, 0);
  face[454] = new Vector3(.55, .1, -.38);
  const vertices = fitCranium(model, face, frame, center, radii);
  near(vertices[0].distanceTo(face[10]), 0);
  near(vertices[8].distanceTo(face[454]), 0);
  for (let ring = 2; ring < model.steps; ring++) {
    const temple = vertices[ring * 36 + 8].clone().sub(center).divide(radii);
    assert(temple.length() <= .974);
  }
  face[454] = null;
  fitCranium(model, face, frame, center, radii);
  for (let ring = 0; ring < model.steps; ring++) assert.equal(vertices[ring * 36 + 8], null);
});

test('profile preserves arm depth and registers each local hand at its own wrist', () => {
  const frame = recording();
  const {positions} = projectFrame(frame, 'avatar');
  for (const side of [0, 1]) {
    const wrist = 511 + 21 * side;
    near(positions[13 + side].z, .30);
    near(positions[15 + side].z, .45);
    near(positions[wrist].distanceTo(positions[15 + side]), 0);
    near(positions[wrist + 5].z - positions[wrist].z, .03);
    near(positions[wrist + 5].x, frame.xy[wrist + 5][0] - .5);
  }
  frame.usable[511 + 5] = false;
  assert.equal(projectFrame(frame, 'avatar').positions[511 + 5], null);
});

test('lateral face follows the ears independently of nose depth, with a normalized fallback on old packages', () => {
  const frame = recording();
  frame.native_xyz[33 + 1][2] = -.8;
  const face = projectFrame(frame, 'face').positions;
  near(face[33 + 234].z, .02);
  near(face[33 + 454].z, .02);
  assert(face[33 + 1].z > face[33 + 234].z);
  assert.equal(face[11], null);
  delete frame.world;
  const legacy = projectFrame(frame, 'avatar').positions;
  near(legacy[15].z, .8 * .42);
  near(legacy[511].z, legacy[15].z);
});

test('elbow bend preserves both bone shafts, rounds the joint and masks an absent forearm', () => {
  const joints = [new Vector3(-.44, 0, 0), new Vector3(), new Vector3(-.1, .37, .17)];
  const sample = elbowCurve(joints, 1);
  for (const t of [0, .5, 1.5, 2]) {
    const bone = t < 1 ? 0 : 1;
    const expected = joints[bone].clone().lerp(joints[bone + 1], t - bone);
    near(sample(joints, t).center.distanceTo(expected), 0);
  }
  const bend = sample(joints, 1);
  assert(bend.center.distanceTo(joints[1]) < .063);
  assert(sample(joints, .999).tangent.dot(sample(joints, 1.001).tangent) > .999);
  near(bend.tangent.length(), 1);
  const missing = [joints[0], joints[1], null];
  assert.equal(elbowCurve(missing, 1)(missing, 1.5), null);
});
