import {validDigest} from './repos-train.mjs';
import {videoVariants} from './corpus.mjs';

const nonnegative = n => Number.isSafeInteger(n) && n >= 0;

export function readSequence(data, row) {
  if (data.text!=null && typeof data.text!=='string') throw Error('La referencia debe ser texto.');
  if (data.schema==='lsa-studio-sequence/1' && !row) {
    if (data.dataset!==null || data.split!==null || !data.id || data.id!==data.package_id || typeof data.id!=='string'
        || !validDigest(data.points_sha256) || (data.source_video_sha256!==null && !validDigest(data.source_video_sha256)))
      throw Error('El archivo de captura local tiene una identidad inválida.');
  } else {
    checkCatalog(data,row);
  }
  if (data.tensor_index_sha256!=null && !validDigest(data.tensor_index_sha256)) throw Error('Huella del índice tensorial inválida.');
  return readFrames(data,row);
}

function checkCatalog(data,row) {
  if (!row || data.schema !== 'lsa-pages-sequence/1' || data.dataset !== row.dataset || data.id !== row.id || data.split !== row.split)
    throw Error('La secuencia debe coincidir con el corpus, el ID y la partición del catálogo.');
  for (const key of ['source_video_sha256','points_sha256']) {
    if (!validDigest(data[key])) throw Error('La huella '+key+' está ausente.');
  }
  const variants=videoVariants(row), sources=row.point_sources || [];
  if (variants.length && !variants.some(v=>v.sha256===data.source_video_sha256)) throw Error('La huella del RGB no coincide.');
  const pair=sources.find(s=>s.sha256===data.points_sha256 && s.video===data.source_video_sha256);
  if (sources.length ? !pair : row.points_sha256 && row.points_sha256!==data.points_sha256) throw Error('La huella de los puntos y su RGB difiere del índice.');
  if (row.text && data.text && row.text.trim() !== data.text.trim()) throw Error('La referencia escrita difiere para '+row.id+'.');
}

function readFrames(data,row) {
  if (![data.width,data.height].every(n=>Number.isSafeInteger(n) && n>0) || !Array.isArray(data.frames) || !data.frames.length)
    throw Error('La secuencia debe indicar sus dimensiones y cuadros.');
  let lastIndex=-1, lastStamp=-1;
  for (const f of data.frames) {
    if (!nonnegative(f.index) || f.index <= lastIndex || !nonnegative(f.timestamp_us) || f.timestamp_us <= lastStamp
        || !Array.isArray(f.points)) throw Error('La secuencia contiene cuadros o tiempos inválidos.');
    if ((f.segment_id != null && !Number.isSafeInteger(f.segment_id))
        || (f.time_valid != null && typeof f.time_valid !== 'boolean')) throw Error('Segmento o validez temporal inválidos.');
    if (f.world != null) {
      const groups=[f.world.pose,...(f.world.hands || [])];
      if (groups.length!==3 || groups.some((g,k)=>!Array.isArray(g) || g.length>(k?21:33)
          || g.some(p=>p!==null && !(Array.isArray(p) && p.length===3 && p.every(v=>v===null || Number.isFinite(v))))))
        throw Error('Coordenadas mundiales inválidas.');
    }
    if (f.face_expression != null && (typeof f.face_expression!=='object' || Array.isArray(f.face_expression)
        || !Object.values(f.face_expression).every(Number.isFinite))) throw Error('Expresión facial inválida.');
    const seen = new Set();
    for (const p of f.points) {
      if (!Array.isArray(p) || ![4,5].includes(p.length) || !nonnegative(p[0]) || p[0]>=553 || seen.has(p[0])
          || !Number.isFinite(p[1]) || !Number.isFinite(p[2]) || !(p[3]===null || Number.isFinite(p[3]))
          || (p.length===5 && ![0,1,false,true].includes(p[4]))) throw Error('Hay un punto H553 inválido o duplicado.');
      seen.add(p[0]);
    }
    lastIndex=f.index; lastStamp=f.timestamp_us;
  }
  const cues = data.cues ?? [];
  if (!Array.isArray(cues) || cues.some(c=>!c || !Number.isSafeInteger(c.start_us) || !Number.isSafeInteger(c.end_us)
      || c.end_us<=c.start_us || typeof c.text!=='string')) throw Error('La pista de subtítulos tiene intervalos inválidos.');
  return {frames:data.frames,width:data.width,height:data.height,source_video_sha256:data.source_video_sha256,
    package_id:data.package_id, points_sha256:data.points_sha256,tensor_index_sha256:data.tensor_index_sha256,
    text:data.text || row?.text || '',local_role:data.local_role || row?.local_role,
    cues:row?.dataset==='lsa64' && !['attached','reference_file','sidecar'].includes(data.cue_source)
      ? [] : cues.map(c=>({start:c.start_us/1e6,end:c.end_us/1e6,text:c.text}))};
}

export function frameAt(frames,timestampUs) {
  let lo=0, hi=frames.length;
  while (lo<hi) {
    const mid=Math.floor((lo+hi)/2);
    if (frames[mid].timestamp_us<=timestampUs) lo=mid+1; else hi=mid;
  }
  return Math.max(0,lo-1);
}

export function sequenceFrame(sequence, offset) {
  const original=sequence.frames[offset];
  const {index,timestamp_us}=original;
  const points=sequence.decodePoints ? sequence.decodePoints(offset) : original.points;
  const xyz=Array(553).fill(null), xy=Array(553).fill(null), usable=Array(553).fill(false);
  let confidence;
  for (const [slot,x,y,z,observed=1,score] of points) {
    xyz[slot]=[x,y,z]; xy[slot]=[x,y]; usable[slot]=Boolean(observed);
    if (score!==undefined) {(confidence ??= Array(553).fill(null))[slot]=score;}
  }
  return {index:offset,frame_index:index,timestamp_us,width:sequence.width,height:sequence.height,
    native_xyz:xyz,xy,usable,world:original.world ?? {pose:[],hands:[[],[]]},
    ...(confidence ? {point_confidence:confidence} : {}),face_expression:original.face_expression ?? {},
    segment_id:original.segment_id ?? 0,time_valid:original.time_valid ?? true};
}
