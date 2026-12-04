import assert from 'node:assert/strict';
import test from 'node:test';
import {canInterpolate, decodeAvatarBlock, interpolateFrame, playAvatar} from '../visualization_tools/lsa_tensor_studio/web/avatar-motion.js';

function frame(index, value) {
  const xy = Array(553).fill(null);
  const usable = Array(553).fill(false);
  const native = Array(553).fill(null);
  xy[511] = [value, 0.5];
  native[511] = [value, 0.5, -0.1];
  usable[511] = true;
  return {
    xy, usable, native_xyz: native, time_valid: true, segment_id: 4,
    index, frame_index: index, timestamp_us: (index + 1) * 40_000,
    width: 640, height: 480, sample_aspect_num: 1, sample_aspect_den: 1, roi: [0, 0, 640, 480],
    world: {pose: [], hands: [[[value, 0.2, -0.01]], []]},
  };
}

test('interpolates display landmarks and time without changing source records', () => {
  const a = frame(1, 0.25);
  const b = frame(2, 0.75);
  const blend = interpolateFrame(a, b, 0.5);
  assert.equal(blend.interpolated, true);
  assert.equal(blend.timestamp_us, 100_000);
  assert.deepEqual(blend.xy[511], [0.5, 0.5]);
  assert.deepEqual(blend.world.hands[0][0], [0.5, 0.2, -0.01]);
  assert.deepEqual(a.xy[511], [0.25, 0.5]);
  assert.deepEqual(b.xy[511], [0.75, 0.5]);
  assert.equal(interpolateFrame(a, b, 0), a);
  assert.equal(interpolateFrame(a, b, 1), b);
});

test('keeps unsupported points absent between an observed and missing endpoint', () => {
  const a = frame(1, 0.25);
  const b = frame(2, 0.75);
  b.usable[511] = false;
  const blend = interpolateFrame(a, b, 0.5);
  assert.equal(blend.xy[511], null);
  assert.equal(blend.native_xyz[511], null);
  assert.equal(blend.world.hands[0][0], null);
});

test('refuses cuts, changes in projection and clocks outside the support window', () => {
  const a = frame(1, 0.25);
  const b = frame(2, 0.75);
  assert(canInterpolate(a, b));
  for (const change of [
    {segment_id: 5}, {frame_index: 3}, {time_valid: false},
    {timestamp_us: 400_000}, {roi: [4, 0, 640, 480]}, {sample_aspect_num: 2},
  ]) {
    const after = {...b, ...change};
    assert(!canInterpolate(a, after));
    assert.equal(interpolateFrame(a, after, 0.5), a);
  }
});

test('decodes original coordinates, unknown depth, world support and optional links', () => {
  const meta = {index: 7, frame_index: 14, timestamp_us: 467134, world: true};
  const header = new TextEncoder().encode(JSON.stringify({version: 1, frames: [meta], edges: [[511, 12]]}));
  const headerSize = Math.ceil(header.length / 4) * 4;
  const buffer = new ArrayBuffer(4 + headerSize + 4 * ((553 + 75) * 3 + 1));
  new DataView(buffer).setUint32(0, headerSize, true);
  const headerView = new Uint8Array(buffer, 4, headerSize);
  headerView.fill(32);
  headerView.set(header);
  const coords = new Float32Array(buffer, 4 + headerSize);
  coords.fill(NaN);
  coords.set([0.125, 0.75], 511 * 3);
  coords.set([-0.25, 0, 0.001], (553 + 33) * 3);
  coords[coords.length - 1] = 2.125;
  const [value] = decodeAvatarBlock(buffer);
  assert.equal(value.timestamp_us, meta.timestamp_us);
  assert.equal(value.frame_index, meta.frame_index);
  assert.equal(value.xy[510], null);
  assert.equal(value.usable[510], false);
  assert.deepEqual(value.native_xyz[511], [0.125, 0.75, null]);
  assert.deepEqual(value.world.hands[0][0], [-0.25, 0, Math.fround(0.001)]);
  assert.deepEqual(value.relations, [{source: 511, target: 12, value: 2.125}]);
  assert.throws(() => decodeAvatarBlock(buffer.slice(0, -4)), /incompleto/);
});

test('blocks follow physical timestamps and commit only the latest due frame on a slow screen', async () => {
  const source = Array.from({length: 28}, (_, index) => frame(index, 0.25));
  source[3].timestamp_us += 10_000;
  let tick;
  const commits = [], requests = [], finish = [], draws = [];
  playAvatar({
    frame: source[0], length: source.length, speed: 1, minInterpolationInterval: 45,
    readFrames: async (start, end) => { requests.push([start, end]); return source.slice(start, end); },
    frameDuration: () => 40, draw: f => draws.push(f), commit: f => commits.push(f),
    finish: error => finish.push(error), schedule: fn => { tick = fn; return 1; }, cancel() {},
  });
  await Promise.resolve();
  tick(10);
  tick(30);
  assert.deepEqual(draws, []);
  tick(138); // frame 3 has not reached its displaced timestamp, 140 ms.
  assert.equal(commits.at(-1), source[2]);
  tick(140);
  assert.equal(commits.at(-1), source[3]);
  for (let now = 187; now < 1250 && !finish.length; now += 77) {
    tick(now);
    await Promise.resolve();
  }
  assert.deepEqual(requests, [[1, 13], [13, 25], [25, 28]]);
  assert.equal(commits.at(-1), source.at(-1));
  assert.deepEqual(finish, [undefined]);
});

test('stopping cancels a block in flight and stale deliveries never change the displayed frame', async () => {
  let resolve, signal, tick;
  const seen = [];
  const stop = playAvatar({
    frame: frame(0, 0.25), length: 5, speed: 1, frameDuration: () => 40,
    readFrames: (start, end, abort) => { signal = abort; return new Promise(done => { resolve = done; }); },
    draw: value => seen.push(value), commit: value => seen.push(value), finish: error => seen.push(error),
    schedule: fn => { tick = fn; return 1; }, cancel() {},
  });
  stop();
  assert.equal(signal.aborted, true);
  resolve([]);
  await Promise.resolve();
  tick(2000);
  assert.deepEqual(seen, []);
});

test('MANUS resumes from the next sample after a long renderer stall, then uses source time',async()=>{
  const frames=Array.from({length:12},(_,i)=>frame(i,.2));
  const seen=[];
  let tick;
  const stop=playAvatar({frame:frames[0],length:frames.length,speed:.25,maxCatchUpMs:250,
    minInterpolationInterval:Infinity,readFrames:async(a,b)=>frames.slice(a,b),frameDuration:()=>40,
    draw:()=>assert.fail(),commit:f=>seen.push(f.index),finish:()=>{},
    schedule:fn=>{tick=fn;return 1;},cancel(){}});
  await Promise.resolve();
  for(const time of [0,16,3016,3032,3175,3176,3336])tick(time);
  assert.deepEqual(seen,[1,2,3]);
  stop();
});
