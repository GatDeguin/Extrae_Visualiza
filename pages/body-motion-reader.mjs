import {checkCrc,directory,nativeInteger,npy,sha256} from './tensor-archive.mjs';

const POINTS = 553;
const COMPONENTS = ['point_motion_image', 'point_motion_origin', 'point_motion_basis', 'point_motion_scale'];
const MASK = 'point_body_motion_valid';
const CLOCK = {
  timestamp_us: '<i8', frame_index: '<i8', delta_seconds: '<f8', segment_id: '<i4',
  time_valid: '|b1', pts: '<i8', pts_valid: '|b1', time_base_num: '<i8', time_base_den: '<i8',
};
const NATIVE_CLOCK = ['pts', 'time_base_num', 'time_base_den'];
const MAX_FRAMES = 16384;
const MAX_CHUNKS = 256;
const MAX_CHUNK_FRAMES = 256;
const MAX_NPZ_BYTES = 5 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 96 * 1024;
const MAX_ARCHIVE_BYTES = 384 * 1024 * 1024;
const UTF8 = new TextDecoder('utf-8', {fatal: true});
const positiveSafe = value => Number.isSafeInteger(value) && value > 0;
const digestPattern = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/u.test(value);
const chunkName = start => `motion-${String(start).padStart(9, '0')}.npz`;

function require(condition, message) {
  if (!condition) throw Error(message);
}

function keysMatch(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

async function decodeBlock(blob, count, signal) {
  const names = [...COMPONENTS, MASK, ...Object.keys(CLOCK)];
  const entries = await directory(blob, 8, names.length,
    name => name.endsWith('.npy') && names.includes(name.slice(0, -4)), signal);
  require(entries.size === names.length, 'Faltan arrays requeridos en el bloque corporal.');
  const arrays = {};
  for (const name of names) {
    const dtype = CLOCK[name] ?? (name === MASK ? '|b1' : '<f4');
    const dimensions = name in CLOCK ? [count] : name === MASK ? [count, POINTS] : [count, POINTS, 2];
    arrays[name] = await npy(entries.get(`${name}.npy`), dtype, dimensions, signal);
    signal?.throwIfAborted();
  }
  return arrays;
}

function validateManifest(manifest, entries, sequence) {
  require(manifest?.schema === 'lsa-body-frame-motion/1' && manifest.source_space_version === 'lsa-euclidean-v3'
    && digestPattern(manifest.tensor_spaces_sha256) && manifest.points_sha256 === sequence.points_sha256
    && manifest.tensor_index_sha256 === sequence.tensor_index_sha256 && manifest.frames === sequence.frames.length,
  'El ZIP corresponde a otra secuencia, generación o versión tensorial.');
  require(keysMatch(manifest.shapes, ['coordinate', 'mask']) && keysMatch(manifest.dtypes, ['coordinate', 'mask'])
    && JSON.stringify(manifest.shapes.coordinate) === '["time",553,2]'
    && JSON.stringify(manifest.shapes.mask) === '["time",553]'
    && manifest.dtypes.coordinate === 'float32' && manifest.dtypes.mask === 'bool'
    && keysMatch(manifest.coordinates, COMPONENTS) && keysMatch(manifest.clock, Object.keys(CLOCK)),
  'Los espacios del diagnóstico corporal no coinciden con el contrato.');
  for (const info of Object.values(manifest.coordinates)) {
    require(info?.mask === MASK && info.unit === 'shoulder_width_per_second'
      && JSON.stringify(info.axes) === '["anatomical_left","up"]', 'Convención corporal incompatible.');
  }
  require(Array.isArray(manifest.chunks) && manifest.chunks.length === entries.size - 1
    && manifest.chunks.length <= MAX_CHUNKS, 'Cantidad de bloques corporales incompatible.');
  let end = 0;
  for (const chunk of manifest.chunks) {
    require(keysMatch(chunk, ['file', 'sha256', 'start', 'end']) && chunk.start === end
      && positiveSafe(chunk.end) && chunk.end > end && chunk.end <= manifest.frames
      && chunk.end - end <= MAX_CHUNK_FRAMES && chunk.file === chunkName(end)
      && entries.has(chunk.file) && digestPattern(chunk.sha256)
      && entries.get(chunk.file).size <= MAX_NPZ_BYTES, 'Índice de bloques de movimiento inválido.');
    end = chunk.end;
  }
  require(end === manifest.frames, 'El índice de movimiento no cubre toda la secuencia.');
}

function verifyRow(block, offset, frame, previous) {
  const time = block.timestamp_us[offset];
  const index = block.frame_index[offset];
  const segment = block.segment_id[offset];
  const timeValid = block.time_valid[offset];
  const ptsValid = block.pts_valid[offset];
  const delta = block.delta_seconds[offset];
  require(Number.isSafeInteger(frame.index) && frame.index >= 0 && index === BigInt(frame.index)
    && Number.isSafeInteger(frame.timestamp_us) && frame.timestamp_us >= 0 && time === BigInt(frame.timestamp_us)
    && segment === frame.segment_id && typeof frame.time_valid === 'boolean' && timeValid === Number(frame.time_valid)
    && typeof frame.pts_valid === 'boolean' && ptsValid === Number(frame.pts_valid)
    && (!previous || (time > previous.time && index > previous.index)), 'El reloj del ZIP difiere de la secuencia.');
  const elapsed = previous ? time - previous.time : 0n;
  require(delta === 0 || (previous && timeValid && previous.timeValid && segment >= 0 && segment === previous.segment
    && elapsed <= 250000n && delta === Number(elapsed) / 1e6), 'Intervalo temporal de movimiento inválido.');

  const pts = block.pts[offset];
  const numerator = block.time_base_num[offset];
  const denominator = block.time_base_den[offset];
  let nativeMatched = false;
  if (ptsValid) {
    require(numerator > 0n && denominator > 0n, 'Base de tiempo PTS inválida.');
    const present = NATIVE_CLOCK.map(key => Object.hasOwn(frame, key));
    if (present.some(Boolean)) {
      require(present.every(Boolean) && pts === nativeInteger(frame.pts)
        && numerator === nativeInteger(frame.time_base_num) && denominator === nativeInteger(frame.time_base_den),
      'Los PTS originales del ZIP difieren de la secuencia.');
      nativeMatched = true;
    }
    if (previous?.ptsValid && previous.timeValid && timeValid && previous.segment === segment) {
      const base = denominator * previous.denominator;
      const advance = (pts * numerator * previous.denominator - previous.pts * previous.numerator * denominator) * 1000000n;
      const error = advance - elapsed * base;
      require(advance > 0n && error >= -base && error <= base, 'Los PTS y el reloj relativo no concuerdan.');
    }
  }

  const point = offset * POINTS;
  for (let i = point; i < point + POINTS; i++) {
    const observed = block[MASK][i];
    require(observed === 0 || (observed === 1 && delta > 0), 'Máscara corporal inválida.');
    for (const name of COMPONENTS) {
      const x = block[name][2 * i];
      const y = block[name][2 * i + 1];
      require(Number.isFinite(x) && Number.isFinite(y) && (observed || (x === 0 && y === 0)),
        'Valor corporal sin soporte o fuera de rango.');
    }
  }
  return {time, index, segment, timeValid, ptsValid, pts, numerator, denominator, nativeMatched};
}

export async function openBodyMotion(file, sequence, {signal} = {}) {
  signal?.throwIfAborted();
  require(file instanceof Blob && file.size <= MAX_ARCHIVE_BYTES, 'Elegí un ZIP de movimiento corporal de tamaño admitido.');
  require(Array.isArray(sequence?.frames) && positiveSafe(sequence.frames.length) && sequence.frames.length <= MAX_FRAMES
    && digestPattern(sequence.points_sha256) && digestPattern(sequence.tensor_index_sha256),
  'Abrí primero una secuencia H553 con huellas verificables.');
  require(typeof DecompressionStream === 'function', 'El navegador no puede descomprimir este diagnóstico corporal.');
  const entries = await directory(file, 0, MAX_CHUNKS + 1,
    name => name === 'manifest.json' || /^motion-\d{9}\.npz$/u.test(name), signal);
  const metadata = entries.get('manifest.json');
  require(metadata && metadata.size <= MAX_MANIFEST_BYTES, 'Falta un manifiesto corporal de tamaño admitido.');
  const body = new Uint8Array(await metadata.data.arrayBuffer());
  signal?.throwIfAborted();
  checkCrc(body, metadata);
  const manifest = JSON.parse(UTF8.decode(body));
  validateManifest(manifest, entries, sequence);

  const cache = new Map();
  let prior, ptsCount = 0, nativeCount = 0;
  for (const [i, chunk] of manifest.chunks.entries()) {
    signal?.throwIfAborted();
    const entry = entries.get(chunk.file);
    const bytes = new Uint8Array(await entry.data.arrayBuffer());
    signal?.throwIfAborted();
    checkCrc(bytes, entry);
    const digest = await sha256(bytes);
    signal?.throwIfAborted();
    require(digest === chunk.sha256, 'La huella de un bloque corporal no coincide.');
    const block = await decodeBlock(entry.data, chunk.end - chunk.start, signal);
    signal?.throwIfAborted();
    for (let slot = chunk.start; slot < chunk.end; slot++) {
      prior = verifyRow(block, slot - chunk.start, sequence.frames[slot], prior);
      ptsCount += Number(prior.ptsValid);
      nativeCount += Number(prior.nativeMatched);
    }
    if (i === 0) cache.set(0, block);
  }

  const pending = new Map();
  let queued = Promise.resolve();
  function blockAt(index) {
    signal?.throwIfAborted();
    if (cache.has(index)) {
      const block = cache.get(index);
      cache.delete(index);
      cache.set(index, block);
      return block;
    }
    if (!pending.has(index)) {
      const chunk = manifest.chunks[index];
      const promise = queued.then(async () => {
        signal?.throwIfAborted();
        const block = await decodeBlock(entries.get(chunk.file).data, chunk.end - chunk.start, signal);
        signal?.throwIfAborted();
        cache.set(index, block);
        if (cache.size > 2) cache.delete(cache.keys().next().value);
        return block;
      }).finally(() => pending.delete(index));
      pending.set(index, promise);
      queued = promise.catch(() => {});
    }
    return pending.get(index);
  }

  return {frames: manifest.frames, pointsSha256: manifest.points_sha256, tensorIndexSha256: manifest.tensor_index_sha256,
    nativeClockMatched: ptsCount > 0 && ptsCount === nativeCount,
    async readFrame(slot) {
      signal?.throwIfAborted();
      require(Number.isSafeInteger(slot) && slot >= 0 && slot < manifest.frames, 'Cuadro corporal fuera de rango.');
      const index = manifest.chunks.findIndex(chunk => slot < chunk.end);
      const row = slot - manifest.chunks[index].start;
      const block = await blockAt(index);
      signal?.throwIfAborted();
      const at = row * POINTS;
      const ptsValid = Boolean(block.pts_valid[row]);
      return {frameIndex: Number(block.frame_index[row]), timestampUs: Number(block.timestamp_us[row]),
        ptsValid, deltaSeconds: block.delta_seconds[row], valid: block[MASK].slice(at, at + POINTS),
        ...(ptsValid ? {pts: String(block.pts[row]), timeBaseNumerator: String(block.time_base_num[row]),
          timeBaseDenominator: String(block.time_base_den[row])} : {}),
        components: Object.fromEntries(COMPONENTS.map(name => [name, block[name].slice(2 * at, 2 * (at + POINTS))]))};
    }};
}
