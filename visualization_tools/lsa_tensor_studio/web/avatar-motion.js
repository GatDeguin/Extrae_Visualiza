import {interpolateHandMotion} from './hand-kinematics.js';

const MAX_GAP_US = 250_000;
const MAX_STRIDED_GAP_US = 100_000;
const MAX_PRESENTATION_HZ = 60;
const BLOCK_SIZE = 12;
const RIGHT_HAND = 532;
const LEFT_HAND = 511;

function sameRect(left, right) {
  return left === right || Array.isArray(left) && Array.isArray(right)
    && left.length === right.length && left.every((value, i) => value === right[i]);
}

export function canInterpolate(from, to) {
  if (!from?.time_valid || !to?.time_valid || !Number.isInteger(from.segment_id) || from.segment_id < 0
    || to.segment_id !== from.segment_id || !Number.isSafeInteger(from.frame_index) || from.frame_index < 0
    || !Number.isSafeInteger(to.frame_index) || to.frame_index <= from.frame_index
    || !Number.isSafeInteger(from.timestamp_us) || !Number.isSafeInteger(to.timestamp_us)) return false;
  const slots = from.index != null || to.index != null;
  if (slots && (!Number.isSafeInteger(from.index) || from.index < 0 || to.index !== from.index + 1)) return false;
  const strided = to.frame_index !== from.frame_index + 1;
  if (strided && (!slots || from.pts_valid !== true || to.pts_valid !== true)) return false;
  const elapsed = to.timestamp_us - from.timestamp_us;
  return elapsed > 0 && elapsed <= (strided ? MAX_STRIDED_GAP_US : MAX_GAP_US)
    && from.width === to.width && from.height === to.height
    && from.sample_aspect_num === to.sample_aspect_num && from.sample_aspect_den === to.sample_aspect_den
    && sameRect(from.roi, to.roi);
}

function blend(a, b, fraction) {
  return Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * fraction : null;
}

function blendVector(a, b, fraction, size) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  return Array.from({ length: size }, (_, component) => blend(a[component], b[component], fraction));
}

export function interpolateFrame(from, to, fraction) {
  if (!Number.isFinite(fraction) || fraction <= 0 || !canInterpolate(from, to)
    || !Array.isArray(from.xy) || !Array.isArray(to.xy)) return from;
  if (fraction >= 1) return to;
  const xy = from.xy.map((point, i) => {
    if ((from.usable && !from.usable[i]) || (to.usable && !to.usable[i])) return null;
    const value = blendVector(point, to.xy[i], fraction, 2);
    return value?.every(Number.isFinite) ? value : null;
  });
  const usable = xy.map(point => point !== null);
  const vectorAt = (a, b, i) => usable[i] ? blendVector(a, b, fraction, 3) : null;
  const native_xyz = from.native_xyz?.map((point, i) => vectorAt(point, to.native_xyz?.[i], i));
  const world = from.world && to.world ? {
    pose: from.world.pose?.map((point, i) => vectorAt(point, to.world.pose?.[i], i)),
    hands: from.world.hands?.map((hand, side) => hand?.map((point, i) => {
      const base = side === 0 ? LEFT_HAND : RIGHT_HAND;
      return vectorAt(point, to.world.hands?.[side]?.[i], base + i);
    })),
  } : undefined;
  const hand_motion = interpolateHandMotion(
    from.hand_motion ?? from.avatar_derivative?.hands, to.hand_motion ?? to.avatar_derivative?.hands, fraction,
  );
  const avatar_derivative = from.avatar_derivative && hand_motion
    ? {...from.avatar_derivative, hands: hand_motion} : undefined;
  const hand_surface = from.hand_surface && to.hand_surface
    ? from.hand_surface.map((hand, s) => hand.map((measure, d) => {
      const next = to.hand_surface[s]?.[d];
      if (!measure || !next) return null;
      const blended = blendVector(measure, next, fraction, 5);
      // A missing optical observation at either endpoint cannot acquire confidence by blending.
      blended[2] = Math.min(measure[2], next[2]);
      blended[4] = Math.min(measure[4], next[4]);
      return blended;
    })) : undefined;
  const face_expression = Object.fromEntries(Object.entries(from.face_expression || {})
    .filter(([k]) => Number.isFinite(to.face_expression?.[k]))
    .map(([k,v]) => [k, blend(v,to.face_expression[k],fraction)]));
  return { ...from, xy, usable, native_xyz, world, hand_motion, avatar_derivative, hand_surface, face_expression,
    source_timestamp_us: from.source_timestamp_us ?? from.timestamp_us,
    timestamp_us: Math.round(blend(from.timestamp_us, to.timestamp_us, fraction)), pts_valid: false, interpolated: true };
}

/** Gate drawing on a display-time grid. Missed opportunities never queue extra draws. */
export function createPresentationGate(targetHz = MAX_PRESENTATION_HZ) {
  let next = -Infinity;
  let last = -Infinity;
  let previousRate = MAX_PRESENTATION_HZ;
  return (now, render, force = false) => {
    const preferred = typeof targetHz === 'function' ? targetHz() : targetHz;
    const rate = Number.isFinite(preferred) && preferred > 0 ? Math.min(preferred, MAX_PRESENTATION_HZ) : MAX_PRESENTATION_HZ;
    const interval = 1000 / rate;
    if (rate !== previousRate) {
      next = last + interval;
      previousRate = rate;
    }
    // Display callbacks can land a fraction of a millisecond early.
    if (!force && now + 0.25 < next) return false;
    if (render(rate) === false) return false;
    next = now - next >= interval ? now + interval : next + interval;
    last = now;
    return true;
  };
}

// A padded JSON header carries the original clocks and projection. The body contains
// native XYZ, optional world XYZ and optional relation distances, in that order per frame.
export function decodeAvatarBlock(buffer) {
  const headerSize = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerSize)));
  if (header.version !== 1) throw new Error('Versión de reproducción desconocida.');
  const values = new Float32Array(buffer, 4 + headerSize);
  let offset = 0;
  function vector() {
    const x = values[offset++], y = values[offset++], z = values[offset++];
    return [Number.isFinite(x) ? x : null, Number.isFinite(y) ? y : null, Number.isFinite(z) ? z : null];
  }
  const frames = header.frames.map(meta => {
    const native_xyz = Array.from({length: 553}, vector);
    const xy = native_xyz.map(([x, y]) => x === null || y === null ? null : [x, y]);
    const world = meta.world ? {
      pose: Array.from({length: 33}, vector),
      hands: [Array.from({length: 21}, vector), Array.from({length: 21}, vector)],
    } : undefined;
    const relations = [];
    for (const [source, target] of header.edges) {
      const value = values[offset++];
      if (Number.isFinite(value)) relations.push({source, target, value});
    }
    return {...meta, playbackOnly: true, xy, native_xyz, world, relations, usable: xy.map(Boolean)};
  });
  if (offset !== values.length) throw new Error('El bloque de reproducción está incompleto.');
  return frames;
}

export function playAvatar({ frame, length, speed, readFrames, frameDuration, draw, commit, finish,
  targetHz, minInterpolationInterval = 0, maxCatchUpMs = targetHz === undefined ? Infinity : 250,
  canDrawInterpolated = () => true,
  schedule = requestAnimationFrame, cancel = cancelAnimationFrame }) {
  const controller = new AbortController();
  const buffer = new Map();
  let current = frame;
  let started = null;
  let requestId;
  let loading = false;
  let nextToRead = current.index + 1;
  let lastDraw = -Infinity;
  let pendingRender = false;
  const present = targetHz === undefined ? null : createPresentationGate(targetHz);

  function stop() {
    controller.abort();
    if (requestId !== undefined) cancel(requestId);
    buffer.clear();
  }

  async function advanceBuffer() {
    if (loading || nextToRead >= length || buffer.size > BLOCK_SIZE / 2) return;
    loading = true;
    const start = nextToRead;
    const end = Math.min(length, start + BLOCK_SIZE);
    try {
      const batch = await readFrames(start, end, controller.signal);
      if (controller.signal.aborted) return;
      if (batch.length !== end - start || batch.some((value, i) => value?.index !== start + i)) {
        throw new Error('Los cuadros del avatar no coinciden con el bloque solicitado.');
      }
      for (const value of batch) buffer.set(value.index, value);
      nextToRead = end;
    } catch (error) {
      if (!controller.signal.aborted) {
        stop();
        finish(error);
      }
    } finally {
      loading = false;
    }
  }

  function tick(now) {
    if (controller.signal.aborted) return;
    let advanced = false;
    let next = buffer.get(current.index + 1);
    let between;
    while (next) {
      started ??= now;
      const elapsed = next.timestamp_us - current.timestamp_us;
      const interval = current.time_valid && next.time_valid && Number.isFinite(elapsed) && elapsed > 0
        ? elapsed / 1000 : frameDuration(current.index);
      const displayInterval = interval / speed;
      const deadline = started + displayInterval;
      if (now < deadline) {
        if (now > started && displayInterval >= minInterpolationInterval) between = displayInterval;
        break;
      }
      // Resume at the next sample after a long renderer stall. Captions follow
      // the original source clock instead of skipping through a sign.
      started = now-deadline>maxCatchUpMs ? now : deadline;
      current = next;
      buffer.delete(current.index);
      next = buffer.get(current.index + 1);
      advanced = true;
    }
    if (advanced) {
      pendingRender = Boolean(present);
      commit(current, {render:!present});
      if (controller.signal.aborted) return;
      if (!present) lastDraw = now;
    }
    const ended = current.index >= length - 1;
    const drawBetween = hz => {
      if (!between || now - lastDraw < minInterpolationInterval / 2
        || !canDrawInterpolated({now, intervalMs:between, from:current, to:next, targetHz:hz})) return false;
      const blended = interpolateFrame(current, next, (now - started) / between);
      if (blended === current || blended.timestamp_us <= current.timestamp_us
        || blended.timestamp_us >= next.timestamp_us) return false;
      draw(blended);
      lastDraw = now;
      return true;
    };
    if (present) {
      present(now, hz => {
        if (!pendingRender) return drawBetween(hz);
        pendingRender = false;
        // The source commit is exact, but the display can already be between samples.
        if (!ended && drawBetween(hz)) return;
        draw(current);
        lastDraw = now;
      }, ended);
    } else if (!advanced) drawBetween();

    if (controller.signal.aborted) return;
    if (ended) {
      stop();
      finish();
      return;
    }
    if (advanced) advanceBuffer();
    if (!next) started = null; // Hold the last observation through a network stall.
    requestId = schedule(tick);
  }

  advanceBuffer();
  requestId = schedule(tick);
  return stop;
}
