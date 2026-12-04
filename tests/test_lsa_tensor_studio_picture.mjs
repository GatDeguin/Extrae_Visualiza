import assert from 'node:assert/strict';
import test from 'node:test';
import {Picture} from '../visualization_tools/lsa_tensor_studio/web/viewer.js';

test('RGB, points and clock commit together; superseded bitmaps never reach the canvas', async t => {
  const pending = new Map();
  const closed = [];
  const stage = {};
  const displayed = [];
  const picture = Object.assign(Object.create(Picture.prototype), {
    canvas: {}, inspect() {},
    draw() { displayed.push([this.frame?.index, this.image?.index]); },
  });
  t.mock.method(globalThis, 'fetch', async url => ({
    ok: true, headers: new Headers({'X-Frame-Index':url}), blob: async () => Number(url),
  }));
  const temporary = {
    createImageBitmap: index => new Promise(resolve => pending.set(index, () => resolve({
      index, close: () => closed.push(index),
    }))),
    document: {getElementById: () => stage},
  };
  for (const [name, value] of Object.entries(temporary)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {configurable:true, value});
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
  }
  let clock = null;
  const show = index => picture.setFrame({index}, String(index), () => { clock = index; });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const first = show(1);
  await settle(); pending.get(1)(); await first;
  const late = show(2);
  await settle();
  const next = show(3);
  await settle();
  assert.deepEqual(displayed, [[1,1]]);
  assert.equal(clock, 1);
  pending.get(3)(); await next;
  pending.get(2)(); assert.equal(await late, false);
  assert.deepEqual(displayed, [[1,1],[3,3]]);
  assert.equal(clock, 3);
  assert.deepEqual(closed, [1,2]);
  await picture.setFrame({index:4});
  assert.deepEqual(displayed.at(-1), [4,undefined]);
  assert.deepEqual(closed, [1,2,3]);
});
