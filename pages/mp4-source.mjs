import {createFile, MP4BoxBuffer} from './vendor/mp4box/mp4box.all.mjs';
import {MAX_BROWSER_FRAMES} from './browser-capture.mjs';

const MAX_BOXES = 4096;
const MAX_METADATA = 16 * 1024 * 1024;
const MAX_SAMPLES = 200000;
const MAX_RASTER = 16384;
const MATRIX_UNIT = 65536; // MP4 uses 16.16 fixed point for affine coordinates.
const MATRIX_W = 1073741824; // Homogeneous unit in 2.30 fixed point.
const MATRIX_IDENTITY = [MATRIX_UNIT, 0, 0, 0, MATRIX_UNIT, 0, 0, 0, MATRIX_W];
const CLOCKWISE_BASIS = [
  [MATRIX_UNIT, 0, 0, MATRIX_UNIT],
  [0, MATRIX_UNIT, -MATRIX_UNIT, 0],
  [-MATRIX_UNIT, 0, 0, -MATRIX_UNIT],
  [0, -MATRIX_UNIT, MATRIX_UNIT, 0],
];
const EXTENDED_AVC_PROFILES = new Set([44, 83, 86, 100, 110, 118, 122, 128, 134, 135, 138, 139, 144, 244]);
const AVC_ASPECT = [
  null, [1, 1], [12, 11], [10, 11], [16, 11], [40, 33], [24, 11], [20, 11], [32, 11],
  [80, 33], [18, 11], [15, 11], [64, 33], [160, 99], [4, 3], [3, 2], [2, 1],
];
const positive = value => Number.isSafeInteger(value) && value > 0;
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;

function require(condition, message) {
  if (!condition) throw Error(message);
}

async function slice(file, start, end, signal) {
  signal?.throwIfAborted();
  const data = await file.slice(start, end).arrayBuffer();
  signal?.throwIfAborted();
  return data;
}

function boxHeader(view, offset, limit, at = 0) {
  require(limit - offset >= 8 && view.byteLength - at >= 8, 'Cabecera de caja MP4 incompleta.');
  const type = String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + at + 4, 4));
  const value = view.getUint32(at);
  let header = 8, size = value || limit - offset;
  if (value === 1) {
    require(view.byteLength - at >= 16, 'Tamaño extendido de caja MP4 incompleto.');
    header = 16;
    size = Number(view.getBigUint64(at + 8));
  }
  require(Number.isSafeInteger(size) && size >= header && size <= limit - offset, 'Una caja MP4 excede su contenedor.');
  return {type, offset, size, start: offset + header, end: offset + size};
}

async function separateMetadata(file, signal) {
  let brand, movie, count = 0;
  const media = [], fragments = [];
  for (let offset = 0; offset < file.size;) {
    require(++count <= MAX_BOXES, 'El MP4 tiene demasiadas cajas principales para la captura local.');
    require(file.size - offset >= 8, 'Cabecera de caja MP4 incompleta.');
    let view = new DataView(await slice(file, offset, offset + 8, signal));
    if (view.getUint32(0) === 1) {
      require(file.size - offset >= 16, 'Tamaño extendido de caja MP4 incompleto.');
      view = new DataView(await slice(file, offset, offset + 16, signal));
    }
    const box = boxHeader(view, offset, file.size);
    if (box.type === 'ftyp') {
      require(!brand, 'El MP4 declara más de una caja de formato.');
      brand = box;
    } else if (box.type === 'moov') {
      require(!movie, 'El MP4 declara más de un índice de película.');
      movie = box;
    } else if (box.type === 'mdat') {
      media.push(box);
    } else if (box.type === 'moof') {
      require(movie, 'Un fragmento MP4 aparece antes de su índice de inicialización.');
      fragments.push(box);
    } else require(box.type !== 'pssh', 'El MP4 cifrado requiere otro lector.');
    offset = box.end;
  }
  require(brand && movie && media.length, 'El archivo no contiene el formato, índice y datos de un MP4.');
  const metadataBytes = fragments.reduce((total, box) => total + box.size, brand.size + movie.size);
  require(brand.size >= 16 && metadataBytes <= MAX_METADATA, 'Los metadatos MP4 exceden el tamaño admitido.');
  const buffer = new MP4BoxBuffer(brand.size + movie.size);
  const bytes = new Uint8Array(buffer);
  // Keep only metadata in the parser. The sample tables still contain their absolute source offsets.
  bytes.set(new Uint8Array(await slice(file, brand.offset, brand.end, signal)));
  bytes.set(new Uint8Array(await slice(file, movie.offset, movie.end, signal)), brand.size);
  return {buffer, movieStart: brand.size + movie.start - movie.offset, media, fragments};
}

function children(view, start, end) {
  const result = [];
  for (let offset = start; offset < end;) {
    require(result.length < MAX_BOXES, 'El índice MP4 tiene demasiadas cajas anidadas.');
    const box = boxHeader(view, offset, end, offset);
    result.push(box);
    offset = box.end;
  }
  return result;
}

function checkTableSizes(buffer, movieStart, fragmented) {
  const view = new DataView(buffer);
  const boxes = children(view, movieStart, buffer.byteLength);
  require(boxes.filter(box => box.type === 'mvex').length === Number(fragmented) && !boxes.some(box => box.type === 'pssh'),
    'El índice MP4 tiene una estructura de fragmentos incompleta o está cifrado.');
  for (const track of boxes.filter(box => box.type === 'trak')) {
    let parent = track;
    for (const type of ['mdia', 'minf', 'stbl']) {
      const next = children(view, parent.start, parent.end).filter(box => box.type === type);
      require(next.length === 1, 'La estructura de tablas MP4 de una pista es ambigua.');
      [parent] = next;
    }
    const tables = children(view, parent.start, parent.end);
    require(!tables.some(box => ['senc', 'saio', 'saiz'].includes(box.type)), 'El MP4 contiene protección de muestras.');
    const timing = tables.filter(box => box.type === 'stts');
    require(timing.length === 1 && timing[0].end >= timing[0].start + 8,
      'El MP4 tiene una tabla de decodificación ambigua.');
    const timingRuns = view.getUint32(timing[0].start + 4);
    require(timingRuns <= MAX_SAMPLES && (!fragmented || timingRuns === 0)
      && timing[0].end === timing[0].start + 8 + timingRuns * 8,
      'La tabla de decodificación MP4 no es completa.');
    const sizes = tables.filter(box => box.type === 'stsz' || box.type === 'stz2');
    require(sizes.length === 1 && sizes[0].end >= sizes[0].start + 12, 'El MP4 tiene una tabla de tamaños ambigua.');
    const sampleCount = view.getUint32(sizes[0].start + 8);
    require(sampleCount <= MAX_SAMPLES && (!fragmented || sampleCount === 0),
      'El MP4 excede el límite de muestras o mezcla una tabla clásica con fragmentos.');
    if (sizes[0].type === 'stsz') {
      const length = view.getUint32(sizes[0].start + 4), count = view.getUint32(sizes[0].start + 8);
      require(sizes[0].end === sizes[0].start + 12 + (length ? 0 : count * 4), 'La tabla MP4 de tamaños no es completa.');
    }
  }
}

function spsBits(nal) {
  require(nal instanceof Uint8Array && nal.length >= 4 && nal.length <= 65535
    && (nal[0] & 0x9f) === 7, 'El AVC no contiene un SPS válido.');
  const bytes = [];
  let zeros = 0, slot = 0;
  for (let i = 1; i < nal.length; i++) {
    const value = nal[i];
    if (zeros === 2 && value === 3) {
      require(i + 1 < nal.length && nal[i + 1] <= 3, 'El SPS AVC tiene relleno inválido.');
      zeros = 0;
      continue;
    }
    bytes.push(value);
    zeros = value === 0 ? zeros + 1 : 0;
  }
  function read(count) {
    require(slot + count <= bytes.length * 8, 'El SPS AVC termina antes de declarar la imagen.');
    let result = 0;
    for (let i = 0; i < count; i++, slot++) result = result * 2 + ((bytes[slot >> 3] >> (7 - (slot & 7))) & 1);
    return result;
  }
  function unsigned() {
    let count = 0;
    while (!read(1)) require(++count <= 30, 'Un parámetro AVC excede el rango admitido.');
    return 2 ** count - 1 + read(count);
  }
  function signed() {
    const value = unsigned();
    return value & 1 ? (value + 1) / 2 : -(value / 2);
  }
  return {read, unsigned, signed};
}

function skipScalingMatrix(read, signed, chroma) {
  const lists = chroma === 3 ? 12 : 8;
  for (let i = 0; i < lists; i++) {
    if (!read(1)) continue;
    let last = 8, next = 8;
    for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
      if (next !== 0) next = (last + signed() + 256) & 255;
      last = next || last;
    }
  }
}

function avcGeometry(nal) {
  const {read, unsigned, signed} = spsBits(nal);
  const profile = read(8);
  read(16);
  unsigned();
  let chroma = 1, separated = false;
  if (EXTENDED_AVC_PROFILES.has(profile)) {
    chroma = unsigned();
    require(chroma <= 3, 'El AVC tiene un formato de color no reconocido.');
    if (chroma === 3) separated = Boolean(read(1));
    unsigned();
    unsigned();
    read(1);
    if (read(1)) skipScalingMatrix(read, signed, chroma);
  }
  unsigned();
  const pictureOrder = unsigned();
  require(pictureOrder <= 2, 'El AVC declara un orden de imágenes incompatible.');
  if (pictureOrder === 0) unsigned();
  if (pictureOrder === 1) {
    read(1);
    signed();
    signed();
    const offsets = unsigned();
    require(offsets <= 255, 'El AVC excede el límite de referencias del reloj de imágenes.');
    for (let i = 0; i < offsets; i++) signed();
  }
  unsigned();
  read(1);
  const codedWidth = (unsigned() + 1) * 16;
  const codedHeight = (unsigned() + 1) * 16;
  require(read(1) === 1, 'La captura local todavía no admite AVC entrelazado.');
  read(1);
  let width = codedWidth, height = codedHeight;
  if (read(1)) {
    const chromaArray = separated ? 0 : chroma;
    const cropWidth = chromaArray === 1 || chromaArray === 2 ? 2 : 1;
    const cropHeight = chromaArray === 1 ? 2 : 1;
    width -= cropWidth * (unsigned() + unsigned());
    height -= cropHeight * (unsigned() + unsigned());
  }
  let aspect = null;
  if (read(1) && read(1)) {
    const code = read(8);
    require(code < AVC_ASPECT.length || code === 255, 'El AVC declara una relación de píxel desconocida.');
    aspect = code === 255 ? [read(16), read(16)] : AVC_ASPECT[code];
    require(!aspect || aspect.every(positive), 'El AVC declara una relación de píxel inválida.');
  }
  require([codedWidth, codedHeight, width, height].every(value => positive(value) && value <= MAX_RASTER),
    'El ráster AVC excede el tamaño admitido.');
  return {codedWidth, codedHeight, width, height, aspect};
}

function sameRatio(left, right) {
  return BigInt(left[0]) * BigInt(right[1]) === BigInt(right[0]) * BigInt(left[1]);
}

function pixelAspect(entry, streamAspect = null) {
  const pasp = entry.pasp ? [entry.pasp.hSpacing, entry.pasp.vSpacing] : null;
  require(!pasp || (pasp.every(positive) && (!streamAspect || sameRatio(pasp, streamAspect))),
    'La relación de píxel del contenedor es inválida o contradice la configuración del video.');
  const [sarNumerator, sarDenominator] = pasp || streamAspect || [1, 1];
  return {sarNumerator, sarDenominator};
}

function configurationRecord(bytes, box, label) {
  const start = box.start + box.hdr_size, end = box.start + box.size;
  require(nonnegative(start) && end > start && end <= bytes.byteLength,
    `La configuración ${label} queda fuera de los metadatos.`);
  return bytes.slice(start, end);
}

function avcConfig(track, entry, bytes) {
  const avc = entry.avcC;
  require(avc?.configurationVersion === 1
    && [0, 1, 3].includes(avc.lengthSizeMinusOne)
    && avc.SPS?.length && avc.PPS?.length, 'La pista debe tener una configuración AVC avc1 única y sin cifrado.');
  const geometry = avcGeometry(avc.SPS[0].data);
  for (const header of avc.SPS.slice(1)) {
    const other = avcGeometry(header.data);
    require(['codedWidth', 'codedHeight', 'width', 'height'].every(key => geometry[key] === other[key])
      && (geometry.aspect === other.aspect || (geometry.aspect && other.aspect && sameRatio(geometry.aspect, other.aspect))),
    'El AVC cambia de resolución o relación de píxel entre sus configuraciones.');
  }
  require(geometry.width === entry.width && geometry.height === entry.height,
    'El ráster visible AVC difiere de las dimensiones declaradas en el MP4.');
  const description = configurationRecord(bytes, avc, 'AVC');
  require(description.length >= 7 && description[0] === 1 && /^avc1\.[a-f0-9]{6}$/iu.test(track.codec),
    'No se pudo conservar el registro AVC original.');
  const {width, height, codedWidth, codedHeight} = geometry;
  return {width, height, ...pixelAspect(entry, geometry.aspect),
    config: {codec: track.codec, codedWidth, codedHeight, description}};
}

function hevcConfig(track, entry, bytes) {
  const hevc = entry.hvcC;
  require(hevc?.configurationVersion === 1 && entry.boxes?.filter(box => box.type === 'hvcC').length === 1
    && [0, 1, 3].includes(hevc.lengthSizeMinusOne), 'La pista debe conservar un registro hvcC único y válido.');
  require(hevc.general_profile_space === 0 && hevc.general_profile_idc === 1 && hevc.chroma_format_idc === 1
    && hevc.bit_depth_luma_minus8 === 0 && hevc.bit_depth_chroma_minus8 === 0 && !entry.dvcC && !entry.dvvC,
  'La extracción local admite HEVC Main de 8 bits y muestreo 4:2:0.');
  const arrays = hevc.nalu_arrays;
  for (const type of [32, 33, 34]) { // VPS, SPS, PPS in the original hvcC record.
    const matching = arrays.filter(array => array.nalu_type === type);
    const first = matching[0];
    const nal = first?.[0]?.data;
    require(matching.length === 1 && first.completeness === 1 && first.length === 1
      && nal?.length > 2 && nal[0] === (type << 1) && nal[1] > 0 && nal[1] < 8,
    'El registro de parámetros HEVC requiere un conjunto VPS, SPS y PPS completos de la capa base.');
  }
  const description = configurationRecord(bytes, hevc, 'HEVC');
  const expectedLength = arrays.reduce((size, array) => size + 3
    + array.reduce((length, nal) => length + 2 + nal.data.length, 0), 23);
  require(description.length === expectedLength && /^hvc1\.1\.[a-f0-9]{1,8}\.[lh][1-9]\d{0,2}(?:\.[a-f0-9]{1,2}){0,6}$/iu.test(track.codec),
    'No se pudo conservar el registro HEVC original.');
  const {width, height} = entry;
  require([width, height].every(value => positive(value) && value <= MAX_RASTER),
    'El ráster visible HEVC excede el tamaño admitido.');
  // Unlike AVC, the HEVC dimensions and SAR come from the container. The caller checks the decoded frame.
  return {width, height, ...pixelAspect(entry), config: {codec: track.codec, description}};
}

function displayRotation(trackHeader, movieHeader) {
  require(MATRIX_IDENTITY.every((value, index) => movieHeader?.matrix?.[index] === value),
    'La matriz de orientación de la película MP4 requiere otra ruta de extracción.');
  const matrix = trackHeader?.matrix;
  require(matrix?.length === 9, 'El MP4 no declara una matriz de orientación de pista válida.');
  // MP4 stores x' = a*x + c*y + tx and y' = b*x + d*y + ty for an affine matrix.
  const [a, b, u, c, d, v, tx, ty, w] = matrix;
  const quadrant = CLOCKWISE_BASIS.findIndex(([x, y, z, t]) => a === x && b === y && c === z && d === t);
  require(u === 0 && v === 0 && w === MATRIX_W && quadrant >= 0,
    'La orientación de pista MP4 debe ser un giro rígido de 0°, 90°, 180° o 270°.');
  if (tx !== 0 || ty !== 0) {
    const {width, height} = trackHeader;
    const left = (a < 0 ? width : 0) + (c < 0 ? height : 0);
    const top = (b < 0 ? width : 0) + (d < 0 ? height : 0);
    require(positive(width) && positive(height) && tx === left && ty === top,
      'La orientación de pista MP4 incluye una traslación adicional del cuadro.');
  }
  return quadrant * 90;
}

function editOf(track) {
  if (!track.edts) return null;
  const entries = track.edts.elst?.entries;
  require(entries?.length === 1, 'El MP4 tiene una lista de edición múltiple o incompleta.');
  const edit = entries[0];
  require(positive(edit.segment_duration) && nonnegative(edit.media_time)
    && edit.media_rate_integer === 1 && edit.media_rate_fraction === 0,
  'La lista de edición MP4 incluye relleno, velocidad o recorte no admitido.');
  return edit;
}

function nativeDecodeDurations(table, sampleCount) {
  const counts = table?.sample_counts, deltas = table?.sample_deltas;
  require(table?.version === 0 && counts?.length && counts.length === deltas?.length,
    'El MP4 no declara una tabla de decodificación nativa admitida.');
  const durations = new Uint32Array(sampleCount);
  let offset = 0;
  for (const [index, count] of counts.entries()) {
    const end = offset + count, duration = deltas[index];
    require(positive(count) && end <= sampleCount && (positive(duration) || (duration === 0 && count === 1 && end === sampleCount)),
      'La tabla de decodificación MP4 declara cantidades o duraciones inválidas.');
    durations.fill(duration, offset, end);
    offset = end;
  }
  require(offset === sampleCount, 'La tabla de decodificación MP4 no cubre todas las muestras.');
  return durations;
}

function classicSamples(items, table, edit) {
  require(Array.isArray(items) && positive(items.length) && items.length <= MAX_SAMPLES,
    'El MP4 no tiene un eje de muestras de video admitido.');
  // MP4Box derives the terminal duration from mdhd. Read stts to keep the original sample durations.
  const durations = nativeDecodeDurations(table, items.length);
  const shift = edit?.media_time ?? 0;
  const samples = [];
  let decodeTick = 0;
  for (const [index, item] of items.entries()) {
    const duration = durations[index];
    require(item.dts === decodeTick && Number.isSafeInteger(item.cts)
      && item.description_index === 0 && typeof item.is_sync === 'boolean',
    'El índice MP4 declara bytes, tiempos o descripciones de muestra inválidos.');
    const pts = item.cts - shift, dts = decodeTick - shift;
    require(nonnegative(pts) && Number.isSafeInteger(dts), 'La edición MP4 requiere descartar imágenes.');
    samples.push({pts, dts, duration, offset: item.offset, size: item.size, key: item.is_sync, ordinal: 0});
    decodeTick += duration;
  }
  return samples;
}

function orderedSamples(samples, timescale, movieScale, edit, media) {
  require(samples.length > 0 && samples.every(sample => positive(sample.size) && nonnegative(sample.offset)
    && Number.isSafeInteger(sample.offset + sample.size)
    && media.some(box => sample.offset >= box.start && sample.offset + sample.size <= box.end)),
  'El índice MP4 declara bytes de muestra inválidos.');
  require(samples[0].key, 'El MP4 no inicia con una imagen clave decodificable.');
  const byOffset = [...samples].sort((a, b) => a.offset - b.offset);
  require(byOffset.every((sample, i) => i === 0 || sample.offset >= byOffset[i - 1].offset + byOffset[i - 1].size),
    'El MP4 contiene muestras con rangos de bytes superpuestos.');
  const presentation = [...samples].sort((a, b) => a.pts - b.pts);
  for (const [ordinal, sample] of presentation.entries()) {
    require(ordinal === 0 || sample.pts > presentation[ordinal - 1].pts, 'El MP4 contiene tiempos de presentación duplicados.');
    sample.ordinal = ordinal;
  }
  if (edit) {
    const last = presentation.at(-1);
    const movieDuration = BigInt(edit.segment_duration) * BigInt(timescale);
    const finalPts = BigInt(last.pts) * BigInt(movieScale);
    const difference = movieDuration - (BigInt(last.pts) + BigInt(last.duration)) * BigInt(movieScale);
    const tolerance = BigInt(timescale); // One movie tick for integer edit-duration rounding.
    require(presentation[0].pts === 0 && finalPts < movieDuration && difference >= -tolerance && difference <= tolerance,
      'La edición MP4 no es una simple traslación del eje completo de presentación.');
  }
  return samples;
}

function fullBox(view, box, versions, allowedFlags) {
  let offset = box.start;
  function read(method, size) {
    require(offset + size <= box.end, `La caja MP4 ${box.type} está incompleta.`);
    const value = view[method](offset);
    offset += size;
    return value;
  }
  const header = read('getUint32', 4);
  const version = header >>> 24, flags = header & 0xffffff;
  require(versions.includes(version) && (flags & ~allowedFlags) === 0,
    `La caja MP4 ${box.type} declara una variante de fragmentación incompatible.`);
  return {version, flags, u32: () => read('getUint32', 4), i32: () => read('getInt32', 4),
    u64: () => Number(read('getBigUint64', 8)),
    finish() { require(offset === box.end, `La caja MP4 ${box.type} tiene metadatos adicionales.`); }};
}

function fragmentDefaults(view, box, initial) {
  const header = fullBox(view, box, [0], 0x02003a);
  require(header.u32() === initial.track_id, 'Un fragmento MP4 cambia la pista de video.');
  const index = header.flags & 0x02 ? header.u32() : initial.default_sample_description_index;
  require(index === 1, 'Un fragmento MP4 cambia la configuración de video.');
  const result = {duration: header.flags & 0x08 ? header.u32() : initial.default_sample_duration,
    size: header.flags & 0x10 ? header.u32() : initial.default_sample_size,
    flags: header.flags & 0x20 ? header.u32() : initial.default_sample_flags};
  header.finish();
  return result;
}

async function fragmentSamples(file, fragments, media, initial, signal) {
  const samples = [];
  let lastDecodeTick = -1, lastSequence;
  for (const [index, fragment] of fragments.entries()) {
    const view = new DataView(await slice(file, fragment.start, fragment.end, signal));
    const boxes = children(view, 0, view.byteLength);
    const [sequenceBox, trackBox] = boxes;
    require(boxes.length === 2 && sequenceBox.type === 'mfhd' && trackBox.type === 'traf',
      'El MP4 fragmentado requiere una sola pista de video por fragmento.');
    const sequence = fullBox(view, sequenceBox, [0], 0);
    const ordinal = sequence.u32();
    sequence.finish();
    require(lastSequence === undefined || ordinal === lastSequence + 1, 'La secuencia de fragmentos MP4 está incompleta.');
    lastSequence = ordinal;
    const [headerBox, decodeBox, ...runs] = children(view, trackBox.start, trackBox.end);
    require(headerBox?.type === 'tfhd' && decodeBox?.type === 'tfdt'
      && runs.length > 0 && runs.every(box => box.type === 'trun'),
    'El fragmento MP4 necesita reloj tfdt y un índice de muestras trun sin cifrado.');
    const defaults = fragmentDefaults(view, headerBox, initial);
    const decodeClock = fullBox(view, decodeBox, [0, 1], 0);
    let dts = decodeClock.version === 1 ? decodeClock.u64() : decodeClock.u32();
    decodeClock.finish();
    // A recorder can give the last sample a nominal duration past the next fragment's base.
    // The actual start timestamps still need to advance and durations remain the original values.
    require(nonnegative(dts) && dts > lastDecodeTick, 'El reloj de decodificación del MP4 fragmentado retrocede.');
    let offset = null;
    const payloads = media.filter(box => box.offset >= fragment.end && box.end <= (fragments[index + 1]?.offset ?? file.size));
    for (const box of runs) {
      const run = fullBox(view, box, [0, 1], 0x0f05);
      const count = run.u32();
      require(positive(count) && samples.length + count <= MAX_BROWSER_FRAMES,
        'El MP4 fragmentado excede el límite de cuadros o contiene una lista sin muestras.');
      if (run.flags & 0x01) offset = fragment.offset + run.i32();
      require(nonnegative(offset) && !((run.flags & 0x04) && (run.flags & 0x0400)),
        'El fragmento MP4 declara un desplazamiento de datos o indicadores de muestra ambiguos.');
      const firstFlags = run.flags & 0x04 ? run.u32() : defaults.flags;
      for (let frame = 0; frame < count; frame++) {
        const duration = run.flags & 0x0100 ? run.u32() : defaults.duration;
        const size = run.flags & 0x0200 ? run.u32() : defaults.size;
        const flags = run.flags & 0x0400 ? run.u32() : frame === 0 ? firstFlags : defaults.flags;
        const composition = run.flags & 0x0800 ? (run.version === 1 ? run.i32() : run.u32()) : 0;
        const pts = dts + composition;
        const last = index === fragments.length - 1 && box === runs.at(-1) && frame === count - 1;
        require(nonnegative(pts) && (positive(duration) || (last && duration === 0))
          && positive(size) && nonnegative(flags) && Number.isSafeInteger(dts + duration)
          && payloads.some(payload => offset >= payload.start && offset + size <= payload.end),
        'Una muestra del MP4 fragmentado declara un tiempo o rango de bytes inválido.');
        samples.push({pts, dts, duration, offset, size, key: !(flags & 0x10000), ordinal: 0});
        lastDecodeTick = dts;
        offset += size;
        dts += duration;
      }
      run.finish();
    }
  }
  return samples;
}

export async function openMp4Source(file, {signal} = {}) {
  signal?.throwIfAborted();
  require(file instanceof Blob && positive(file.size), 'Elegí un archivo MP4 local.');
  const {buffer, movieStart, media, fragments} = await separateMetadata(file, signal);
  const fragmented = fragments.length > 0;
  checkTableSizes(buffer, movieStart, fragmented);
  const input = createFile(false);
  let error = false;
  input.onError = () => { error = true; };
  input.appendBuffer(buffer);
  require(!error && input.moov, 'No se pudo interpretar el índice de metadatos MP4.');
  const info = input.getInfo();
  require(Boolean(info.isFragmented) === fragmented && info.videoTracks.length === 1,
    'La captura local requiere exactamente una pista de video MP4.');
  const [track] = info.videoTracks;
  const source = input.getTrackById(track.id);
  const entries = source?.mdia?.minf?.stbl?.stsd?.entries;
  require(entries?.length === 1, 'La configuración múltiple de la pista MP4 requiere otro decodificador.');
  const rotation = displayRotation(source.tkhd, input.moov.mvhd);
  const [entry] = entries;
  const codecType = entry.type;
  require((codecType === 'avc1' || codecType === 'hvc1') && !entry.sinf,
    'La pista necesita video avc1 o hvc1 sin cifrado.');
  require(!entry.clap, 'La pista declara una ventana de presentación adicional que aún no se admite.');
  const timescale = track.timescale, movieScale = input.moov.mvhd.timescale;
  require(positive(timescale) && positive(movieScale), 'La base de tiempo MP4 es inválida.');
  const videoConfig = codecType === 'hvc1' ? hevcConfig : avcConfig;
  const output = videoConfig(track, entry, new Uint8Array(buffer));
  const edit = editOf(source);
  let items;
  if (fragmented) {
    const defaults = input.moov.mvex?.trexs;
    require(info.tracks.length === 1 && defaults?.length === 1 && defaults[0].track_id === track.id
      && codecType === 'avc1' && !edit,
    'El MP4 fragmentado admite una pista AVC de cámara sin ediciones.');
    items = await fragmentSamples(file, fragments, media, defaults[0], signal);
  } else {
    items = classicSamples(input.getTrackSamplesInfo(track.id), source.mdia.minf.stbl.stts, edit);
  }
  const samples = orderedSamples(items, timescale, movieScale, edit, media);
  signal?.throwIfAborted();
  return {...output, codecType, rotation, timescale, frameCount: samples.length, samples};
}
