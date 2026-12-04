import assert from 'node:assert/strict';
import test from 'node:test';
import {Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {irisProjection, sampleFaceOpening} from '../visualization_tools/lsa_tensor_studio/web/model3d.js';

const point = (x, y, z = 0) => new Vector3(x, y, z);
const up = point(0, 1);
const eye = (a, b, z = 0) => [point(-.5, 0), point(0, a, z), point(.5, 0), point(0, b)];

test('measures eyelid opening in the oriented face plane, independent of depth', () => {
  const opened = sampleFaceOpening(eye(.14, -.12), 2, up);
  const closed = sampleFaceOpening(eye(0, 0, .05), 2, up);
  assert.equal(opened.aperture, .26);
  assert.equal(closed.aperture, 0);
  assert.equal(closed.columns[12].upper.distanceTo(closed.columns[12].lower), 0);
  assert.equal(sampleFaceOpening([point(-.5, 0), null, point(.5, 0), point(0, -.1)], 2, up), null);
});

test('iris size stays constant during a partial blink and requires measured rim support', () => {
  const pupil = point(.07, 0);
  const rim = [point(.25, 0), point(.07, .18), point(-.11, 0), point(.07, -.18)];
  const opened = sampleFaceOpening(eye(.16, -.13), 2, up);
  const partlyClosed = sampleFaceOpening(eye(.03, -.08), 2, up);
  const first = irisProjection(opened, pupil, rim);
  assert(first[2] > partlyClosed.aperture);
  assert.deepEqual(irisProjection(partlyClosed, pupil, rim), first);
  assert.equal(irisProjection(opened, pupil, [rim[0], null, rim[2], null]), null);
});
