import {directory, checkCrc, sha256, npy, nativeInteger} from './tensor-archive.mjs';
import {validateWorldTransitions, worldTransitionAtPoint} from './world-transition.mjs';

const SCHEMA = 'lsa-h553-pooled-motion/1';
const CLOCK_SOURCES = {video: 'container_pts', camera: 'desktop_camera_monotonic_reads'};
const RATE_UNITS = {
  point_image_velocity: 'display_width',
  point_signing_velocity: 'shoulder_width',
  region_face_velocity: 'face_local_scale',
  region_mouth_velocity: 'mouth_local_scale',
  region_eye_left_velocity: 'eye_local_scale',
  region_eye_right_velocity: 'eye_local_scale',
  hand_left_local_xyz_velocity: 'hand_local_scale',
  hand_right_local_xyz_velocity: 'hand_local_scale',
  joint_pose_velocity: 'rad',
  joint_hand_left_velocity: 'rad',
  joint_hand_right_velocity: 'rad',
  hand_left_palm_turn_speed: 'rad',
  hand_right_palm_turn_speed: 'rad',
  relation_velocity: 'shoulder_width',
  face_blendshapes_velocity: 'blendshape_coefficient',
};
const STATS = {displacement: '<f8', energy_integral: '<f8', observed_us: '<i8', observed_bits: '|u1'};
const LOCAL_HAND_START = {hand_left_local_xyz_velocity: 511, hand_right_local_xyz_velocity: 532};
const CLOCK_FIELDS = [
  'first_frame_index', 'last_frame_index', 'first_timestamp_us', 'last_timestamp_us',
  'first_pts', 'last_pts', 'time_base_num', 'time_base_den', 'segment_id', 'native_intervals',
  'duration_us', 'pts_valid', 'interval_us',
];
const NATIVE_CLOCK = ['pts', 'time_base_num', 'time_base_den'];
const TYPES = {'<f8': ['float64', 8], '<i8': ['int64', 8], '|u1': ['uint8', 1], '|b1': ['bool', 1]};
const MAX_GROUP = 300;
const MAX_INTERVAL_US = 250000;
const MAX_GROUPS_PER_BLOCK = 64;
const MAX_FRAMES = 16384;
const MAX_CHUNKS = 256;
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_NPZ_BYTES = 24 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 384 * 1024 * 1024;
const MAX_DECODED_BYTES = 768 * 1024 * 1024;
const NATIVE_MIN = -(1n << 63n);
const NATIVE_MAX = (1n << 63n) - 1n;
const UTF8 = new TextDecoder('utf-8', {fatal: true});
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const label = value => typeof value === 'string' && value.length > 0 && value.length <= 128
  && !/[\x00-\x1f\x7f]/u.test(value);
const chunkName = start => 'pooled-' + String(start).padStart(9, '0') + '.npz';
const elements = shape => shape.reduce((total, dim) => total * dim, 1);

function require(condition, message) {
  if (!condition) throw Error(message);
}

function keysMatch(value, keys) {
  return plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function sameArray(a, b) {
  return Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function channelLabels(values, length) {
  require(Array.isArray(values) && values.length === length && values.every(label)
    && new Set(values).size === length, 'Orden o nombres de canales H553 inválidos.');
  return values;
}

function describeFamilies(channels, units) {
  require(keysMatch(units, Object.keys(RATE_UNITS)) && Object.entries(RATE_UNITS).every(([name, unit]) => units[name] === unit),
    'El ZIP declara tasas o unidades de movimiento incompatibles.');
  require(keysMatch(channels, ['point_count', 'point_coordinates', 'local_regions', 'kinematics', 'relation_edges', 'face_blendshapes'])
    && channels.point_count === 553
    && keysMatch(channels.point_coordinates, ['point_image_xy', 'point_signing_xy'])
    && keysMatch(channels.local_regions, ['face', 'mouth', 'eye_left', 'eye_right'])
    && keysMatch(channels.kinematics, ['joint_pose', 'joint_hand_left', 'joint_hand_right']),
  'El ZIP declara una topología H553 incompatible.');
  const {point_image_xy: image, point_signing_xy: signing} = channels.point_coordinates;
  require(image?.unit === RATE_UNITS.point_image_velocity && image?.mask === 'point_image_valid'
    && sameArray(image?.axes, ['image_right', 'image_down'])
    && signing?.unit === RATE_UNITS.point_signing_velocity && signing?.mask === 'point_signing_valid'
    && signing?.frame === 'signing' && sameArray(signing?.axes, ['anatomical_left', 'up']),
  'Las coordenadas proyectadas H553 del ZIP son incompatibles.');
  const shapes = {
    point_image_velocity: [553, 2], point_signing_velocity: [553, 2],
    hand_left_local_xyz_velocity: [21, 3], hand_right_local_xyz_velocity: [21, 3],
    hand_left_palm_turn_speed: [], hand_right_palm_turn_speed: [],
  };
  for (const [name, length] of Object.entries({face: 478, mouth: 40, eye_left: 16, eye_right: 16})) {
    const region = channels.local_regions[name];
    require(keysMatch(region, ['slots', 'frame']) && region.frame === name
      && Array.isArray(region.slots) && region.slots.length === length
      && region.slots.every(slot => nonnegative(slot) && slot < 553)
      && new Set(region.slots).size === length, 'La región local H553 del ZIP es inválida.');
    shapes['region_' + name + '_velocity'] = [length, 2];
  }
  for (const [name, length] of Object.entries({joint_pose: 6, joint_hand_left: 14, joint_hand_right: 14})) {
    channelLabels(channels.kinematics[name], length);
    shapes[name + '_velocity'] = [length];
  }
  const edges = channels.relation_edges;
  require(Array.isArray(edges) && edges.length > 0 && edges.length <= 1024, 'El atlas de relaciones H553 es inválido.');
  const edgeIds = new Set();
  for (const edge of edges) {
    require(keysMatch(edge, ['id', 'kind', 'source', 'target']) && typeof edge.kind === 'string'
      && /^[a-z][a-z0-9_]{0,39}$/u.test(edge.kind)
      && [edge.source, edge.target].every(slot => nonnegative(slot) && slot < 559)
      && edge.source !== edge.target && edge.id === edge.kind + ':' + edge.source + '>' + edge.target
      && !edgeIds.has(edge.id), 'Una relación o un punto virtual H553 es inválido.');
    edgeIds.add(edge.id);
  }
  shapes.relation_velocity = [edges.length, 2];
  shapes.face_blendshapes_velocity = [channelLabels(channels.face_blendshapes, 52).length];
  return Object.entries(RATE_UNITS).map(([name, unit]) => Object.freeze({name, unit, shape: Object.freeze(shapes[name])}));
}

function arraySpecs(families, groupSize) {
  const specs = {};
  for (const name of CLOCK_FIELDS)
    specs[name] = [name === 'pts_valid' ? '|b1' : '<i8', name === 'interval_us' ? [groupSize] : []];
  for (const family of families) {
    for (const [stat, dtype] of Object.entries(STATS)) {
      const shape = stat === 'observed_bits' ? [...family.shape, Math.ceil(groupSize / 8)] : family.shape;
      specs[family.name + '_' + stat] = [dtype, shape];
    }
  }
  return specs;
}

function checkManifest(manifest, entries, sequence) {
  require(manifest?.schema === SCHEMA && manifest.source_space_version === 'lsa-euclidean-v3'
    && Object.hasOwn(CLOCK_SOURCES, manifest.source_type)
    && manifest.clock_source === CLOCK_SOURCES[manifest.source_type]
    && manifest.package_id === sequence.package_id && manifest.points_sha256 === sequence.points_sha256
    && manifest.tensor_index_sha256 === sequence.tensor_index_sha256
    && manifest.source_frames === sequence.frames.length && digest(manifest.tensor_spaces_sha256)
    && (sequence.tensor_spaces_sha256 == null || manifest.tensor_spaces_sha256 === sequence.tensor_spaces_sha256)
    && (manifest.source_type === 'video'
      ? digest(manifest.source_video_sha256) && manifest.source_video_sha256 === sequence.source_video_sha256
      : manifest.source_video_sha256 === null && sequence.source_video_sha256 === null),
  'El ZIP corresponde a otra fuente, secuencia, huella o generación tensorial.');
  require(positive(manifest.group_size) && manifest.group_size <= MAX_GROUP
    && nonnegative(manifest.groups) && manifest.groups < manifest.source_frames
    && nonnegative(manifest.native_intervals) && manifest.native_intervals < manifest.source_frames
    && manifest.groups <= manifest.native_intervals && manifest.native_intervals <= manifest.groups * manifest.group_size
    && Array.isArray(manifest.chunks) && manifest.chunks.length === entries.size - 1,
  'Cantidad de grupos, intervalos o bloques fuera del contrato.');
  const families = describeFamilies(manifest.channels, manifest.rates);
  const specs = arraySpecs(families, manifest.group_size);
  require(keysMatch(manifest.arrays, manifest.groups ? Object.keys(specs) : []),
    'El manifiesto no declara los arrays del movimiento agrupado.');
  let bytesPerGroup = 0;
  for (const [name, declared] of Object.entries(manifest.arrays)) {
    const [dtype, shape] = specs[name];
    const [typeName, width] = TYPES[dtype];
    require(keysMatch(declared, ['dtype', 'shape']) && declared.dtype === typeName
      && sameArray(declared.shape, ['group', ...shape]), 'Forma o tipo de array H553 incompatible.');
    bytesPerGroup += elements(shape) * width;
  }
  require(bytesPerGroup * manifest.groups <= MAX_DECODED_BYTES, 'El volumen de datos agrupados supera el límite del lector.');
  let end = 0;
  for (const chunk of manifest.chunks) {
    require(keysMatch(chunk, ['file', 'sha256', 'start', 'end']) && chunk.start === end
      && positive(chunk.end) && chunk.end > end && chunk.end <= manifest.groups
      && chunk.end - end <= MAX_GROUPS_PER_BLOCK && chunk.file === chunkName(end)
      && entries.has(chunk.file) && entries.get(chunk.file).size <= MAX_NPZ_BYTES && digest(chunk.sha256),
    'Índice o tamaño de un bloque de movimiento agrupado inválido.');
    end = chunk.end;
  }
  require(end === manifest.groups, 'Los bloques no cubren los grupos declarados.');
  return {families, specs};
}

function exactPts(value) {
  const result = nativeInteger(value);
  require(result >= NATIVE_MIN && result <= NATIVE_MAX, 'PTS fuera del rango nativo de 64 bits.');
  return result;
}

function sequenceClock(sequence, source) {
  const frames = [];
  let previous;
  const anyIntervals = sequence.frames.some(frame => plain(frame) && Object.hasOwn(frame, 'pooled_interval_us'));
  for (const frame of sequence.frames) {
    require(plain(frame) && nonnegative(frame.index) && nonnegative(frame.timestamp_us)
      && Number.isSafeInteger(frame.segment_id) && typeof frame.time_valid === 'boolean'
      && typeof frame.pts_valid === 'boolean'
      && (!previous || (frame.index > previous.index && frame.timestamp_us > previous.time)),
    'El índice, orden o reloj de la secuencia H553 es inválido.');
    let pts = 0n, numerator = 0n, denominator = 0n;
    if (frame.pts_valid) {
      require(source === 'video' && NATIVE_CLOCK.every(key => Object.hasOwn(frame, key)),
        'Faltan los PTS originales completos de la secuencia de video.');
      pts = exactPts(frame.pts);
      numerator = exactPts(frame.time_base_num);
      denominator = exactPts(frame.time_base_den);
      require(numerator > 0n && denominator > 0n, 'La base de tiempo de la secuencia es inválida.');
    } else require(NATIVE_CLOCK.every(key => !Object.hasOwn(frame, key)), 'La secuencia declara PTS sin su máscara de validez.');
    if (anyIntervals)
      require(Object.hasOwn(frame, 'pooled_interval_us') && nonnegative(frame.pooled_interval_us)
        && frame.pooled_interval_us <= MAX_INTERVAL_US && (previous || frame.pooled_interval_us === 0),
      'La secuencia tiene marcas incompletas o inválidas de intervalos agrupables.');
    const aspect = [frame.sample_aspect_num ?? 1, frame.sample_aspect_den ?? 1];
    require(aspect.every(positive) && (frame.roi == null
      || (Array.isArray(frame.roi) && frame.roi.length === 4 && frame.roi.every(nonnegative))),
    'La proyección o el recorte de la secuencia es inválido.');
    const geometry = [...aspect, ...(frame.roi ?? [])];
    const current = {index: frame.index, time: frame.timestamp_us, segment: frame.segment_id,
      timeValid: frame.time_valid, ptsValid: frame.pts_valid, pts, numerator, denominator, geometry,
      expectedUs: anyIntervals ? frame.pooled_interval_us : null, world: frame.world_transition};
    frames.push(current);
    previous = current;
  }
  return {frames, anyIntervals};
}

function intervalTime(previous, current, source) {
  const dt = current.time - previous.time;
  require(current.index === previous.index + 1 && previous.timeValid && current.timeValid && current.segment >= 0
    && previous.segment === current.segment && dt > 0 && dt <= MAX_INTERVAL_US
    && sameArray(previous.geometry, current.geometry), 'Un grupo cruza un corte de proyección o reloj de la secuencia.');
  if (source === 'video') {
    const ticks = current.pts - previous.pts;
    const error = ticks * current.numerator * 1000000n - BigInt(dt) * current.denominator;
    require(previous.ptsValid && current.ptsValid && current.numerator === previous.numerator
      && current.denominator === previous.denominator && ticks > 0n
      && error >= -current.denominator && error <= current.denominator,
    'El incremento PTS nativo no coincide con el reloj relativo de la secuencia.');
  }
  require(current.expectedUs === null || current.expectedUs === dt, 'La secuencia no admite ese intervalo nativo.');
  return dt;
}

async function groupArrays(entries, specs, names, count, signal) {
  const result = {};
  for (const name of names) {
    const [dtype, shape] = specs[name];
    result[name] = await npy(entries.get(name + '.npy'), dtype, [count, ...shape], signal);
  }
  return result;
}

async function blockEntries(entry, specs, signal) {
  const keys = Object.keys(specs);
  const entries = await directory(entry.data, 8, keys.length,
    name => name.endsWith('.npy') && Object.hasOwn(specs, name.slice(0, -4)), signal);
  require(entries.size === keys.length, 'Faltan arrays de movimiento en un bloque agrupado.');
  return entries;
}

function verifyGroup(values, row, index, clocks, byIndex, slots, previous, manifest) {
  const {group_size: limit, source_type: source} = manifest;
  const a = byIndex.get(Number(values.first_frame_index[row]));
  const b = byIndex.get(Number(values.last_frame_index[row]));
  const count = Number(values.native_intervals[row]);
  const previousEnd = previous ? byIndex.get(previous.lastFrameIndex) : -1;
  require(a !== undefined && b !== undefined && b - a === count && positive(count) && count <= limit
    && a >= previousEnd && (a !== previousEnd || previous.nativeIntervals === limit),
  'El orden o las fronteras de los grupos de movimiento son inválidos.');
  const start = clocks[a], end = clocks[b], native = source === 'video';
  const duration = end.time - start.time;
  require(values.first_frame_index[row] === BigInt(start.index) && values.last_frame_index[row] === BigInt(end.index)
    && values.first_timestamp_us[row] === BigInt(start.time) && values.last_timestamp_us[row] === BigInt(end.time)
    && values.segment_id[row] === BigInt(start.segment) && values.duration_us[row] === BigInt(duration)
    && values.pts_valid[row] === Number(native)
    && values.first_pts[row] === (native ? start.pts : 0n) && values.last_pts[row] === (native ? end.pts : 0n)
    && values.time_base_num[row] === (native ? start.numerator : 0n)
    && values.time_base_den[row] === (native ? start.denominator : 0n),
  'Las fronteras temporales, PTS o base de tiempo del ZIP difieren de la secuencia.');
  const intervalUs = [];
  for (let j = 0; j < limit; j++) {
    const dt = j < count ? intervalTime(clocks[a + j], clocks[a + j + 1], source) : 0;
    require(values.interval_us[row * limit + j] === BigInt(dt),
      'Los tiempos nativos del grupo no coinciden con la secuencia o su relleno.');
    if (j < count) {
      intervalUs.push(dt);
      slots[a + j + 1] = index;
    }
  }
  return Object.freeze({index, firstFrameIndex: start.index, lastFrameIndex: end.index,
    firstTimestampUs: start.time, lastTimestampUs: end.time,
    nativeIntervals: count, durationUs: duration, ptsValid: native, firstPts: native ? String(start.pts) : null,
    lastPts: native ? String(end.pts) : null, timeBaseNumerator: native ? String(end.numerator) : null,
    timeBaseDenominator: native ? String(end.denominator) : null, intervalUs: Object.freeze(intervalUs)});
}

function verifyFamily(arrays, name, groups, components, bytesPerComponent, clocks, byIndex) {
  const spans = arrays[name + '_observed_us'];
  const bits = arrays[name + '_observed_bits'];
  const displacements = arrays[name + '_displacement'];
  const energies = arrays[name + '_energy_integral'];
  const handStart = LOCAL_HAND_START[name];
  for (const [row, group] of groups.entries()) {
    const times = group.intervalUs;
    const firstSlot = handStart === undefined ? null : byIndex.get(group.firstFrameIndex);
    for (let component = 0; component < components; component++) {
      const offset = row * components + component;
      const handPoint = handStart + Math.floor(component / 3);
      let observed = 0;
      for (let byte = 0; byte < bytesPerComponent; byte++) {
        let mask = bits[offset * bytesPerComponent + byte];
        for (let bit = 0; mask; bit++, mask >>>= 1) {
          if (!(mask & 1)) continue;
          const interval = byte * 8 + bit;
          require(interval < times.length, 'El bitmap de soporte contiene bits en el relleno.');
          if (firstSlot !== null) {
            const world = clocks[firstSlot + interval + 1].world;
            require(world === undefined || worldTransitionAtPoint(world, handPoint) === 2,
              'El soporte WORLD de la velocidad local de la mano contradice la secuencia.');
          }
          observed += times[interval];
        }
      }
      const displacement = displacements[offset], energy = energies[offset];
      require(spans[offset] === BigInt(observed) && observed <= group.durationUs
        && Number.isFinite(displacement) && Number.isFinite(energy) && energy >= 0
        && (observed > 0 || (displacement === 0 && energy === 0)),
      'El tiempo observado, bitmap o energía del componente no coinciden.');
    }
  }
}

function makeFamilyReader(entries, manifest, specs, families, signal) {
  const byName = new Map(families.map(family => [family.name, family]));
  let savedName, savedBlock, savedArrays;
  let queued = Promise.resolve();
  return async function readFamily(groupIndex, name) {
    signal?.throwIfAborted();
    const family = byName.get(name);
    require(nonnegative(groupIndex) && groupIndex < manifest.groups && family, 'Grupo o familia de movimiento inválidos.');
    const chunk = manifest.chunks.find(item => groupIndex < item.end);
    const read = queued.then(async () => {
      signal?.throwIfAborted();
      const keys = Object.keys(STATS).map(stat => name + '_' + stat);
      if (!savedArrays || savedName !== name || savedBlock !== chunk.file) {
        savedArrays = undefined;
        const members = await blockEntries(entries.get(chunk.file), specs, signal);
        savedArrays = await groupArrays(members, specs, keys, chunk.end - chunk.start, signal);
        savedName = name;
        savedBlock = chunk.file;
      }
      signal?.throwIfAborted();
      const count = elements(family.shape);
      const width = Math.ceil(manifest.group_size / 8);
      const start = (groupIndex - chunk.start) * count, end = start + count;
      const [displacement, energyIntegral, observedUs, observedBits] = keys.map(key => savedArrays[key]);
      return {displacement: displacement.slice(start, end), energyIntegral: energyIntegral.slice(start, end),
        observedUs: Float64Array.from(observedUs.subarray(start, end), Number),
        observedBits: observedBits.slice(start * width, end * width)};
    });
    queued = read.catch(() => {});
    return read;
  };
}

export async function openPooledMotion(blob, sequence, {signal} = {}) {
  signal?.throwIfAborted();
  require(blob instanceof Blob && blob.size <= MAX_ARCHIVE_BYTES,
    'Elegí un ZIP de movimiento agrupado de tamaño admitido.');
  require(Array.isArray(sequence?.frames) && positive(sequence.frames.length) && sequence.frames.length <= MAX_FRAMES
    && label(sequence.package_id) && digest(sequence.points_sha256) && digest(sequence.tensor_index_sha256),
  'Abrí primero una secuencia H553 con huellas verificables.');
  require(typeof DecompressionStream === 'function', 'El navegador no puede descomprimir este diagnóstico.');
  const entries = await directory(blob, 0, MAX_CHUNKS + 1,
    name => name === 'manifest.json' || /^pooled-\d{9}\.npz$/u.test(name), signal);
  const metadata = entries.get('manifest.json');
  require(metadata && metadata.size <= MAX_MANIFEST_BYTES, 'Falta un manifiesto agrupado de tamaño admitido.');
  const bytes = new Uint8Array(await metadata.data.arrayBuffer());
  signal?.throwIfAborted();
  checkCrc(bytes, metadata);
  const manifest = JSON.parse(UTF8.decode(bytes));
  const {families, specs} = checkManifest(manifest, entries, sequence);
  const {frames, anyIntervals} = sequenceClock(sequence, manifest.source_type);
  validateWorldTransitions(sequence);
  const byIndex = new Map(frames.map((clock, slot) => [clock.index, slot]));
  const slots = new Int32Array(frames.length).fill(-1);
  const groups = [];
  let intervals = 0;
  for (const chunk of manifest.chunks) {
    signal?.throwIfAborted();
    const entry = entries.get(chunk.file);
    {
      const payload = new Uint8Array(await entry.data.arrayBuffer());
      signal?.throwIfAborted();
      checkCrc(payload, entry);
      require(await sha256(payload) === chunk.sha256, 'La huella de un bloque de movimiento agrupado no coincide.');
    }
    signal?.throwIfAborted();
    const members = await blockEntries(entry, specs, signal);
    const count = chunk.end - chunk.start;
    const values = await groupArrays(members, specs, CLOCK_FIELDS, count, signal);
    const currentGroups = [];
    for (let row = 0; row < count; row++) {
      const group = verifyGroup(values, row, chunk.start + row, frames, byIndex, slots, groups.at(-1), manifest);
      groups.push(group);
      currentGroups.push(group);
      intervals += group.nativeIntervals;
    }
    for (const family of families) {
      const names = Object.keys(STATS).map(stat => family.name + '_' + stat);
      const arrays = await groupArrays(members, specs, names, count, signal);
      verifyFamily(arrays, family.name, currentGroups, elements(family.shape), Math.ceil(manifest.group_size / 8), frames, byIndex);
      signal?.throwIfAborted();
    }
  }
  require(intervals === manifest.native_intervals, 'El conteo nativo declarado no coincide con los grupos.');
  if (anyIntervals)
    require(frames.every((frame, slot) => (slots[slot] >= 0) === (frame.expectedUs > 0)),
      'La cobertura de intervalos del ZIP difiere de la secuencia H553.');
  return {families, channels: manifest.channels, groups: manifest.groups, nativeIntervals: intervals,
    groupSize: manifest.group_size, clockSource: manifest.clock_source, coverageMatched: anyIntervals,
    groupForFrame(slot) {
      if (!nonnegative(slot) || slot >= slots.length || slots[slot] < 0) return null;
      return groups[slots[slot]];
    },
    readFamily: makeFamilyReader(entries, manifest, specs, families, signal)};
}
