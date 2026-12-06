import {validDigest} from './repos-train.mjs';
import {videoVariants} from './corpus.mjs';
import {BROWSER_FILE_SCHEMA,BROWSER_SEQUENCE_SCHEMA,validateBrowserCapture,validateBrowserFileCapture} from './browser-capture.mjs';
import {poseVisible} from './frames.mjs';

const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const positive = n => Number.isSafeInteger(n) && n > 0;

export function readSequence(data, row) {
  if (!data || typeof data!=='object') throw Error('La secuencia debe contener cuadros válidos.');
  if (data.schema===BROWSER_SEQUENCE_SCHEMA && !row) {
    validateBrowserCapture(data);
    return readFrames(data,null,true);
  }
  if (data.schema===BROWSER_FILE_SCHEMA && !row) {
    validateBrowserFileCapture(data);
    return {...readFrames(data,null,true),formatLabel:'H553 de archivo',
      sample_aspect_num:data.source.sample_aspect_num,sample_aspect_den:data.source.sample_aspect_den};
  }
  if (data.text!=null && typeof data.text!=='string') throw Error('La referencia debe ser texto.');
  if (data.schema==='lsa-studio-sequence/1' && !row) {
    if (data.dataset!==null || data.split!==null || !data.id || data.id!==data.package_id || typeof data.id!=='string'
        || !validDigest(data.points_sha256) || (data.source_video_sha256!==null && !validDigest(data.source_video_sha256)))
      throw Error('El archivo de captura local tiene una identidad inválida.');
  } else {
    checkCatalog(data,row);
  }
  if (data.tensor_index_sha256!=null && !validDigest(data.tensor_index_sha256)) throw Error('Huella del índice tensorial inválida.');
  if (data.tensor_spaces_sha256!=null && !validDigest(data.tensor_spaces_sha256)) throw Error('Huella de los espacios tensoriales inválida.');
  if (data.world_support!=null && data.world_support!=='native_independent')
    throw Error('Soporte de coordenadas mundiales desconocido.');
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

function validPoint(point,browser) {
  if (!Array.isArray(point) || !nonnegative(point[0]) || point[0]>=553) return false;
  const [,x,y,z,observed] = point;
  if (browser) {
    return point.length===5 && [x,y,z].some(Number.isFinite)
      && [x,y,z].every(value=>value===null || Number.isFinite(value))
      && (observed===0 || (observed===1 && [x,y].every(value=>Number.isFinite(value) && value>=0 && value<=1)));
  }
  return [4,5].includes(point.length) && Number.isFinite(x) && Number.isFinite(y)
    && (z===null || Number.isFinite(z)) && (point.length===4 || [0,1,false,true].includes(observed));
}

function readFrames(data,row,browser=false) {
  if (![data.width,data.height].every(n=>Number.isSafeInteger(n) && n>0) || !Array.isArray(data.frames) || !data.frames.length)
    throw Error('La secuencia debe indicar sus dimensiones y cuadros.');
  const verifiedBrowserFile = !browser && data.capture_origin==='browser_file';
  const fromBrowser = browser || verifiedBrowserFile || (!row && data.capture_origin==='browser');
  if (fromBrowser && data.source_start_us!=null && !nonnegative(data.source_start_us))
    throw Error('El origen temporal del video es inválido.');
  let lastIndex=-1, lastStamp=-1;
  const pooledClock=Object.hasOwn(data.frames[0],'pooled_interval_us');
  for (const f of data.frames) {
    if (!nonnegative(f.index) || f.index <= lastIndex || !nonnegative(f.timestamp_us) || f.timestamp_us <= lastStamp
        || !Array.isArray(f.points)) throw Error('La secuencia contiene cuadros o tiempos inválidos.');
    if (Object.hasOwn(f,'pooled_interval_us') !== pooledClock || (pooledClock &&
      (!nonnegative(f.pooled_interval_us) || f.pooled_interval_us>250000 || (f.pooled_interval_us>0 &&
        (lastIndex<0 || f.index!==lastIndex+1 || f.pooled_interval_us!==f.timestamp_us-lastStamp))))) {
      throw Error('Reloj de movimiento agrupado inválido.');
    }
    if ((f.segment_id != null && !Number.isSafeInteger(f.segment_id))
        || (f.time_valid != null && typeof f.time_valid !== 'boolean')
        || (f.pts_valid != null && typeof f.pts_valid !== 'boolean')) throw Error('Segmento o validez temporal inválidos.');
    if ([f.sample_aspect_num,f.sample_aspect_den].some(n=>n!=null && !positive(n))
        || f.roi!=null && (!Array.isArray(f.roi) || f.roi.length!==4 || !f.roi.every(nonnegative))) {
      throw Error('Proyección o recorte inválidos.');
    }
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
      if (!validPoint(p,browser) || seen.has(p[0])) throw Error('Hay un punto H553 inválido o duplicado.');
      seen.add(p[0]);
    }
    if (f.partial_points != null) {
      if (!fromBrowser || !Array.isArray(f.partial_points)) throw Error('Coordenadas parciales inválidas.');
      for (const p of f.partial_points) {
        if (!Array.isArray(p) || p.length!==4 || !validPoint([...p,0],true) || seen.has(p[0])
            || (p[1]!==null && p[2]!==null)) throw Error('Coordenadas parciales inválidas.');
        seen.add(p[0]);
      }
    }
    lastIndex=f.index; lastStamp=f.timestamp_us;
  }
  if (browser) return {frames:data.frames,width:data.width,height:data.height,browser:true,
    name:data.name, formatLabel:'H553 del navegador', source_start_us:data.source_start_us, text:'', cues:[]};
  const cues = data.cues ?? [];
  if (!Array.isArray(cues) || cues.some(c=>!c || !Number.isSafeInteger(c.start_us) || !Number.isSafeInteger(c.end_us)
      || c.end_us<=c.start_us || typeof c.text!=='string')) throw Error('La pista de subtítulos tiene intervalos inválidos.');
  return {frames:data.frames,width:data.width,height:data.height,browser:fromBrowser,verifiedBrowserFile,
    source_video_sha256:data.source_video_sha256,
    independentWorld:data.world_support==='native_independent',
    package_id:data.package_id, points_sha256:data.points_sha256,tensor_index_sha256:data.tensor_index_sha256,
    tensor_spaces_sha256:data.tensor_spaces_sha256,
    text:data.text || row?.text || '',local_role:data.local_role || row?.local_role, source_start_us:data.source_start_us,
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
  const point_usable=sequence.browser ? Array(553).fill(false) : null;
  let confidence;
  for (const [slot,x,y,z,observed=1,score] of points) {
    xyz[slot]=[x,y,z];
    if (sequence.browser) {
      point_usable[slot]=Boolean(observed);
      if (point_usable[slot]) xy[slot]=[x,y];
      usable[slot]=point_usable[slot] && (slot>=33 || poseVisible(original.pose_visibility?.[slot]));
    } else {
      xy[slot]=[x,y];
      usable[slot]=Boolean(observed);
    }
    if (score!==undefined) {(confidence ??= Array(553).fill(null))[slot]=score;}
  }
  for (const [slot,x,y,z] of original.partial_points ?? []) xyz[slot]=[x,y,z];
  const nativeWorld=original.world ?? {pose:[],hands:[[],[]]};
  // Keep the portable viewer's supported rendering input identical to older
  // exports, while exposing the raw independently observed components.
  const imageSupport=point_usable ?? usable;
  const maskWorld=(group,start)=>group.map((point,i)=>imageSupport[start+i] ? point : [null,null,null]);
  const world=sequence.independentWorld ? {pose:maskWorld(nativeWorld.pose,0),
    hands:nativeWorld.hands.map((group,side)=>maskWorld(group,511+21*side))} : nativeWorld;
  return {index:offset,frame_index:index,timestamp_us,width:sequence.width,height:sequence.height,
    native_xyz:xyz,xy,usable,world,...(sequence.independentWorld ? {world_native:nativeWorld} : {}),
    ...(confidence ? {point_confidence:confidence} : {}),face_expression:original.face_expression ?? {},
    ...(sequence.browser ? {clock_source:original.clock_source,presented_frames:original.presented_frames,
      native_valid:xyz.map(point=>point?.map(value=>value!==null) ?? [false,false,false]),
      point_usable,pose_visibility:original.pose_visibility,pose_presence:original.pose_presence} : {}),
    segment_id:original.segment_id ?? 0,time_valid:original.time_valid ?? true,
    pts_valid:(!sequence.browser || sequence.verifiedBrowserFile===true) && (original.pts_valid ?? false),
    sample_aspect_num:original.sample_aspect_num ?? sequence.sample_aspect_num ?? 1,
    sample_aspect_den:original.sample_aspect_den ?? sequence.sample_aspect_den ?? 1,roi:original.roi};
}
