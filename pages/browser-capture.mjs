export const BROWSER_SEQUENCE_SCHEMA = 'lsa-browser-sequence/1';
export const BROWSER_FILE_SCHEMA = 'lsa-browser-file-h553/1';
export const MAX_BROWSER_FRAMES = 1800;
export const MAX_BROWSER_ORIGINAL_BYTES = 96 * 1024 * 1024;
export const MAX_BROWSER_IMPORT_BYTES = 128 * 1024 * 1024;
export const MAX_CAPTURE_BYTES = 80 * 1024 * 1024;
const MAX_CONTINUOUS_GAP_US = 250000;
const MEDIA_CLOCK = 'browser_media_time';
const FALLBACK_CLOCK = 'browser_current_time';
const modes = new Set(['camera', 'video']);
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const probabilityOrNull = value => value === null || (Number.isFinite(value) && value >= 0 && value <= 1);

export function browserCaptureName(name) {
  return name.trim().slice(0,128).replace(/[\uD800-\uDFFF]/gu,'\uFFFD');
}

export function captureObservations(frame) {
  const points = [];
  for (const [slot, coordinates] of frame.native_xyz.entries()) {
    if (coordinates?.some(Number.isFinite)) points.push([slot, ...coordinates, Number(frame.point_usable[slot])]);
  }
  return {points, world:frame.world, face_expression:frame.face_expression,
    pose_visibility:frame.pose_visibility, pose_presence:frame.pose_presence};
}

export function ticksToMicroseconds(ticks, numerator, denominator) {
  const scaled = ticks * numerator * 1000000n;
  if (scaled < 0n || denominator <= 0n) throw Error('El reloj del archivo no admite una duración negativa.');
  const whole = scaled / denominator, remainder = scaled % denominator;
  const carry = 2n*remainder > denominator || (2n*remainder === denominator && whole%2n === 1n);
  const exact = Number(whole + BigInt(carry));
  if (!Number.isSafeInteger(exact)) throw Error('El reloj del archivo excede el rango de microsegundos.');
  return exact;
}

function nativeInteger(value) {
  if (typeof value !== 'string' || !/^(?:0|-?[1-9]\d{0,18})$/u.test(value)) throw Error('PTS nativo inválido.');
  const parsed = BigInt(value);
  if (parsed < -(1n << 63n) || parsed >= (1n << 63n)) throw Error('PTS nativo fuera de rango.');
  return parsed;
}

function validDimensions(data) {
  return [data.width,data.height].every(value=>Number.isSafeInteger(value) && value>=1 && value<=16384);
}

function checkPoseConfidence(frame) {
  for (const vector of [frame.pose_visibility, frame.pose_presence]) {
    if (vector != null && (!Array.isArray(vector) || vector.length > 33 || !vector.every(probabilityOrNull)))
      throw Error('La confianza de pose del navegador es inválida.');
  }
}

const detectorSettings = {schema:'lsa-mediapipe-web-recipe/1', delegate:'CPU', running_mode:'VIDEO',
  face_blendshapes:true, pose_segmentation:false, reflected_by_app:false};
const detectorHashes = ['model_sha256','bundle_sha256','wasm_loader_sha256','wasm_binary_sha256'];

export function validateDetectorRecipe(recipe) {
  if (!recipe || typeof recipe!=='object' ||
      Object.keys(recipe).length!==Object.keys(detectorSettings).length+detectorHashes.length ||
      !Object.entries(detectorSettings).every(([key,value])=>recipe[key]===value) ||
      !detectorHashes.every(key=>typeof recipe[key]==='string' && recipe[key].length===64 && /^[a-f0-9]{64}$/u.test(recipe[key])))
    throw Error('Receta de MediaPipe inválida.');
}

export function validateBrowserFileCapture(data) {
  const source = data?.source;
  if (data?.schema !== BROWSER_FILE_SCHEMA || data.mode !== 'video' || typeof data.name !== 'string' ||
    !data.name.trim() || data.name.length>255 || !validDimensions(data) || data.word_sign_alignment!=null ||
    !['webcodecs-avc1','webcodecs-hvc1'].includes(source?.decoder) || !/^[a-f0-9]{64}$/u.test(source.sha256) ||
    !Number.isSafeInteger(source.byte_size) || source.byte_size<=0 ||
    ![source.sample_aspect_num,source.sample_aspect_den].every(n=>Number.isSafeInteger(n) && n>0) ||
    !Array.isArray(data.frames) || data.frames.length<2 || data.frames.length>MAX_BROWSER_FRAMES ||
    source.frame_count!==data.frames.length) throw Error('Identidad de captura de archivo inválida.');
  if (Object.hasOwn(data,'detector')) validateDetectorRecipe(data.detector);
  if (Object.hasOwn(source,'rotation') && ![0,90,180,270].includes(source.rotation)) throw Error('Rotación de pista inválida.');
  if (source.detector_image_size!=null && (!Array.isArray(source.detector_image_size) || source.detector_image_size.length!==2 ||
    !source.detector_image_size.every(n=>Number.isSafeInteger(n) && n>0 && n<=16384))) throw Error('Ráster de MediaPipe inválido.');
  const base = [nativeInteger(source.time_base_num),nativeInteger(source.time_base_den)];
  if (base.some(part=>part<=0n)) throw Error('Base de tiempo del archivo inválida.');
  let first, previousPts, previous;
  for (const [index, frame] of data.frames.entries()) {
    if (frame?.index!==index || frame.clock_source!=='container_pts' || frame.time_valid!==true ||
      Object.hasOwn(frame,'presented_frames') || !nonnegative(frame.segment_id)) throw Error('Índice o reloj de archivo inválido.');
    const pts = nativeInteger(frame.pts);
    first ??= pts;
    if (previousPts!==undefined && pts<=previousPts) throw Error('El reloj nativo del archivo no avanza.');
    const stamp = ticksToMicroseconds(pts-first,...base);
    if (stamp!==frame.timestamp_us || (!previous ? frame.segment_id!==0 :
      stamp<=previous.timestamp_us || frame.segment_id<previous.segment_id || frame.segment_id>previous.segment_id+1 ||
      (stamp-previous.timestamp_us>MAX_CONTINUOUS_GAP_US && frame.segment_id===previous.segment_id)))
      throw Error('La captura no conserva el reloj y los cortes nativos del archivo.');
    checkPoseConfidence(frame);
    previousPts=pts;
    previous=frame;
  }
}

function startsSegment(previous, frame) {
  return !previous.time_valid || !frame.time_valid
    || previous.presented_frames === null || frame.presented_frames === null
    || frame.presented_frames !== previous.presented_frames + 1
    || frame.timestamp_us - previous.timestamp_us > MAX_CONTINUOUS_GAP_US;
}

export function tryCaptureRate(video) {
  const previous = video.playbackRate;
  try {
    video.playbackRate = Math.min(previous, .125);
  } catch {
    return null;
  }
  return previous;
}

export function createBrowserCapture(name, mode, detector) {
  const label = browserCaptureName(name);
  if (!label || !modes.has(mode)) throw Error('Elegí una cámara o un video para capturar.');
  if (detector!==undefined) validateDetectorRecipe(detector);
  const rows = [];
  let width, height, origin, last;
  let bytes = 0;
  let closed = false;
  return {
    get count() {return rows.length;},
    append(frame) {
      if (closed) return null;
      if (rows.length >= MAX_BROWSER_FRAMES) return 'limit';
      if (!nonnegative(frame.timestamp_us) || (last && frame.timestamp_us < origin + last.timestamp_us)) return 'clock';
      if (last && frame.timestamp_us === origin + last.timestamp_us) return null;
      if (!last) {
        ({width, height} = frame);
        origin = frame.timestamp_us;
      }
      if (width !== frame.width || height !== frame.height) return 'resolution';
      const clock_source = frame.clock_source === MEDIA_CLOCK ? MEDIA_CLOCK : FALLBACK_CLOCK;
      const next = {
        index: rows.length, timestamp_us: frame.timestamp_us - origin, segment_id: last?.segment_id ?? 0,
        clock_source, time_valid: clock_source === MEDIA_CLOCK,
        presented_frames: nonnegative(frame.presented_frames) ? frame.presented_frames : null,
      };
      if (last && startsSegment(last, next)) next.segment_id++;
      const row = JSON.stringify({...next,...captureObservations(frame)});
      if (bytes + row.length + 1 > MAX_CAPTURE_BYTES) return 'memory';
      rows.push(row);
      bytes += row.length + 1;
      last = next;
      return rows.length >= MAX_BROWSER_FRAMES ? 'limit' : null;
    },
    finish() {
      closed = true;
      if (rows.length < 2) return null;
      const envelope = JSON.stringify({schema:BROWSER_SEQUENCE_SCHEMA, name:label, mode, width, height,
        ...(detector ? {detector} : {}),
        ...(mode==='video' ? {source_start_us: origin} : {})});
      const parts = [envelope.slice(0, -1), ',"frames":['];
      for (const [index, row] of rows.entries()) {
        if (index) parts.push(',');
        parts.push(row);
      }
      parts.push(']}');
      return new Blob(parts, {type:'application/json'});
    },
  };
}

export function validateBrowserCapture(data) {
  if (data.schema !== BROWSER_SEQUENCE_SCHEMA || typeof data.name !== 'string'
      || !data.name.trim() || data.name.length > 255 || !modes.has(data.mode)
      || data.word_sign_alignment != null) throw Error('Identidad de captura del navegador inválida.');
  if (Object.hasOwn(data,'detector')) validateDetectorRecipe(data.detector);
  if (!validDimensions(data))
    throw Error('Las dimensiones de la captura del navegador son inválidas.');
  if (data.source_start_us != null && (data.mode !== 'video' || !nonnegative(data.source_start_us)))
    throw Error('El origen temporal del video es inválido.');
  if (!Array.isArray(data.frames) || data.frames.length < 2 || data.frames.length > MAX_BROWSER_FRAMES)
    throw Error('La captura debe tener entre 2 y 1800 cuadros.');
  let previous;
  for (const [index, frame] of data.frames.entries()) {
    if (!frame || frame.index !== index || !nonnegative(frame.timestamp_us) || !nonnegative(frame.segment_id)
        || (frame.clock_source !== MEDIA_CLOCK && frame.clock_source !== FALLBACK_CLOCK)
        || frame.time_valid !== (frame.clock_source === MEDIA_CLOCK)
        || (frame.presented_frames !== null && !nonnegative(frame.presented_frames)))
      throw Error('El reloj o índice de la captura del navegador es inválido.');
    if (!previous ? frame.timestamp_us !== 0 || frame.segment_id !== 0
        : frame.timestamp_us <= previous.timestamp_us || frame.segment_id < previous.segment_id
          || (startsSegment(previous,frame) && frame.segment_id === previous.segment_id))
      throw Error('La captura no conserva sus cortes y tiempos de presentación.');
    checkPoseConfidence(frame);
    previous = frame;
  }
}
