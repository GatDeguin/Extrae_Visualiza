import {openMp4Source} from './mp4-source.mjs';
import {BROWSER_FILE_SCHEMA,browserCaptureName,captureObservations,MAX_BROWSER_FRAMES,MAX_BROWSER_ORIGINAL_BYTES,MAX_CAPTURE_BYTES,ticksToMicroseconds} from './browser-capture.mjs';
import {detectedFrame} from './frames.mjs';
import {localDigest} from './local-digest.mjs';

const DECODE_AHEAD = 8;
const MAX_IN_FLIGHT = 32;
const MAX_CONTINUOUS_GAP_US = 250000;

function presentationClock(source) {
  const first = source.samples.reduce((earliest,sample)=>BigInt(sample.pts)<earliest ? BigInt(sample.pts) : earliest,
    BigInt(source.samples[0].pts));
  const base = BigInt(source.timescale);
  const frames = new Array(source.frameCount);
  const coded = source.samples.map(sample=>{
    if (!Number.isSafeInteger(sample.ordinal) || sample.ordinal<0 || sample.ordinal>=frames.length || frames[sample.ordinal])
      throw Error('Hay ordinales de presentación duplicados o fuera de rango.');
    const row = {index:sample.ordinal,pts:String(sample.pts),timestampUs:ticksToMicroseconds(BigInt(sample.pts)-first,1n,base)};
    frames[sample.ordinal]=row;
    return {...sample,timestampUs:row.timestampUs,durationUs:ticksToMicroseconds(BigInt(sample.duration),1n,base)};
  });
  let segment = 0, previous;
  for (const row of frames) {
    if (!row || (previous && row.timestampUs<=previous.timestampUs)) throw Error('Los PTS no dan un orden de presentación único en microsegundos.');
    if (previous && row.timestampUs-previous.timestampUs>MAX_CONTINUOUS_GAP_US) segment++;
    row.segment=segment;
    previous=row;
  }
  return {frames,coded};
}

export function canDecodeLocalMp4() {
  return typeof VideoDecoder==='function' && typeof EncodedVideoChunk==='function';
}

export function detectorSize(width,height,sarNum,sarDen) {
  const aspect=sarNum/sarDen;
  const w=width*Math.max(1,aspect), h=height*Math.max(1,1/aspect);
  const scale=Math.min(1,Math.max(4096,width,height)/Math.max(w,h),Math.sqrt(2*width*height/(w*h)));
  const roundEven=x=>{
    const low=Math.floor(x);
    return Math.max(1,x-low===.5 && low%2===0 ? low : Math.round(x));
  };
  return [roundEven(w*scale),roundEven(h*scale)];
}

export function orientedVideoGeometry(source) {
  const rotation=source.rotation ?? 0;
  if (![0,90,180,270].includes(rotation)) throw Error('Rotación de pista no compatible.');
  const swapped=rotation===90 || rotation===270;
  const width=swapped ? source.height : source.width;
  const height=swapped ? source.width : source.height;
  const sarNumerator=swapped ? source.sarDenominator : source.sarNumerator;
  const sarDenominator=swapped ? source.sarNumerator : source.sarDenominator;
  const [detectorWidth,detectorHeight]=detectorSize(width,height,sarNumerator,sarDenominator);
  return {rotation,width,height,sarNumerator,sarDenominator,detectorWidth,detectorHeight,swapped};
}

export function detectorRaster(source) {
  const geometry=orientedVideoGeometry(source);
  const {rotation,detectorWidth:width,detectorHeight:height,swapped}=geometry;
  if (width*height>16*1024*1024) throw Error('El ráster corregido excede el tamaño admitido para MediaPipe.');
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const painter=canvas.getContext('2d',{alpha:false});
  if (!painter) throw Error('No se pudo preparar el ráster para MediaPipe.');
  if (rotation===90) painter.setTransform(0,1,-1,0,width,0);
  if (rotation===180) painter.setTransform(-1,0,0,-1,width,height);
  if (rotation===270) painter.setTransform(0,-1,1,0,0,height);
  return {canvas,geometry,draw(frame) {
    painter.drawImage(frame,0,0,swapped ? height : width,swapped ? width : height);
  }};
}

function displayAspectMatches(frame, source) {
  const {width,height,sarNumerator:n,sarDenominator:d}=source;
  const {displayWidth,displayHeight}=frame;
  if (!(displayWidth>0 && displayHeight>0)) return false;
  const horizontal=BigInt(width)*BigInt(n), vertical=BigInt(height)*BigInt(d);
  const error=BigInt(displayWidth)*vertical-BigInt(displayHeight)*horizontal;
  return 2n*(error<0n ? -error : error)<=vertical+horizontal;
}

/** Decode in file order and process each frame in presentation order while its raster is alive. */
export async function decodeOfflineVideo(file, source, onFrame, {signal} = {}) {
  signal?.throwIfAborted();
  if (!canDecodeLocalMp4()) throw Error('Este navegador necesita WebCodecs para extraer el archivo completo.');
  if (!source.frameCount || source.samples.length!==source.frameCount) throw Error('El índice MP4 no acredita todos los cuadros.');
  const {frames,coded}=presentationClock(source);
  let decoded=0, submitted=0, failure, unblock;
  const hevc=source.codecType==='hvc1';
  let support=await VideoDecoder.isConfigSupported(hevc ? {...source.config,hardwareAcceleration:'prefer-hardware'} : source.config);
  if (hevc && !support.supported) support=await VideoDecoder.isConfigSupported(source.config);
  signal?.throwIfAborted();
  if (!support.supported) throw Error(`WebCodecs no admite el perfil ${hevc ? 'HEVC' : 'AVC'} de este archivo en el dispositivo.`);
  const wake=()=>{unblock?.();unblock=undefined;};
  let processed=Promise.resolve();
  const decoder=new VideoDecoder({output(frame) {
    // WebCodecs does not await its output callback. Serialize any asynchronous graph reset.
    processed=processed.then(async()=>{
      try {
        if (failure || signal?.aborted) return;
        const expected=frames[decoded];
        if (!expected || frame.timestamp!==expected.timestampUs || frame.visibleRect.width!==source.width || frame.visibleRect.height!==source.height
          || (frame.rotation ?? 0)!==0 || frame.flip===true)
          throw Error('El decodificador entregó un cuadro con reloj, orden o ráster distinto al índice MP4.');
        if (hevc && !displayAspectMatches(frame,source))
          throw Error('El aspecto de los píxeles HEVC decodificados difiere del índice del archivo.');
        await onFrame(frame,expected);
        decoded++;
      } catch (error) {
        failure??=error;
      } finally {
        frame.close();
        wake();
      }
    });
  },error(error) {failure??=error;wake();}});
  const abort=()=>{if (decoder.state!=='closed') decoder.close();wake();};
  decoder.addEventListener('dequeue',wake);
  signal?.addEventListener('abort',abort,{once:true});
  const check=()=>{signal?.throwIfAborted();if(failure)throw failure;};
  try {
    decoder.configure(support.config);
    for (const row of coded) {
      while (decoder.decodeQueueSize>=DECODE_AHEAD || submitted-decoded>=MAX_IN_FLIGHT) {
        check();
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('El decodificador dejó de avanzar.')),10000);
          unblock=()=>{clearTimeout(timer);resolve();};
        });
      }
      check();
      const data=await file.slice(row.offset,row.offset+row.size).arrayBuffer();
      check();
      if (data.byteLength!==row.size) throw Error('Faltan bytes de un cuadro codificado.');
      decoder.decode(new EncodedVideoChunk({data,type:row.key ? 'key' : 'delta',timestamp:row.timestampUs,
        ...(row.durationUs>0 ? {duration:row.durationUs} : {})}));
      submitted++;
    }
    await decoder.flush();
    await processed;
    check();
    if (decoded!==frames.length) throw Error('El decodificador omitió uno o más cuadros del archivo.');
    return decoded;
  } catch (error) {
    signal?.throwIfAborted();
    const cause=failure??=error;
    if (hevc && (cause.name==='NotSupportedError' || /unsupported configuration/i.test(cause.message)))
      throw Error('El dispositivo no pudo decodificar el perfil HEVC de este archivo.',{cause});
    throw cause;
  } finally {
    signal?.removeEventListener('abort',abort);
    decoder.removeEventListener('dequeue',wake);
    if (decoder.state!=='closed') decoder.close();
    await processed;
  }
}

async function originalDigest(file) {
  const bytes=await file.arrayBuffer();
  if (!globalThis.crypto?.subtle) return localDigest(bytes,'SHA-256');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
}

async function indexedSource(file,signal) {
  if (!(file instanceof Blob) || file.size<1 || file.size>MAX_BROWSER_ORIGINAL_BYTES)
    throw Error('Elegí un MP4 o MOV local de hasta 96 MiB para la extracción completa.');
  const source=await openMp4Source(file,{signal});
  if (source.frameCount<2 || source.frameCount>MAX_BROWSER_FRAMES)
    throw Error('La extracción completa admite entre 2 y 1800 cuadros por archivo.');
  return source;
}

function sourceMetadata(file,source,digest,geometry) {
  const {rotation,sarNumerator,sarDenominator,detectorWidth,detectorHeight}=geometry;
  return {sha256:digest,byte_size:file.size,frame_count:source.frameCount,rotation,
    decoder:source.codecType==='hvc1' ? 'webcodecs-hvc1' : 'webcodecs-avc1',time_base_num:'1',time_base_den:String(source.timescale),
    sample_aspect_num:sarNumerator,sample_aspect_den:sarDenominator,detector_image_size:[detectorWidth,detectorHeight]};
}

/** Verify the selected original again without running landmark detection. */
export async function verifyNativeCaptureSource(file,{expectedSha256,onProgress=()=>{},signal}={}) {
  const source=await indexedSource(file,signal);
  const sha256=await originalDigest(file);
  signal?.throwIfAborted();
  if (expectedSha256 && sha256!==expectedSha256) throw Error('La huella del original difiere de la captura H553.');
  const geometry=orientedVideoGeometry(source);
  const clock=[];
  onProgress(0,source.frameCount);
  await decodeOfflineVideo(file,source,(_,row)=>{
    clock.push([row.pts,row.timestampUs,row.segment]);
    if (clock.length===source.frameCount || clock.length%15===0) onProgress(clock.length,source.frameCount);
  },{signal});
  return {schema:'lsa-webcodecs-source/1',width:geometry.width,height:geometry.height,clock,
    ...sourceMetadata(file,source,sha256,geometry)};
}

export async function extractOfflineH553(file,{createDetector,onProgress=()=>{},signal}={}) {
  const source=await indexedSource(file,signal);
  const sha256=await originalDigest(file);
  signal?.throwIfAborted();
  const {canvas,geometry,draw}=detectorRaster(source);
  const {width,height}=geometry;
  const rows=[];
  let tracker, length=0, segment=0;
  try {
    tracker=await createDetector();
    const recipe=tracker.recipe;
    const recipeIdentity=JSON.stringify(recipe);
    signal?.throwIfAborted();
    onProgress(0,source.frameCount);
    await decodeOfflineVideo(file,source,async(decoded,clock)=>{
      if (clock.segment!==segment) {
        tracker.close();
        tracker=null;
        tracker=await createDetector();
        signal?.throwIfAborted();
        if (JSON.stringify(tracker.recipe)!==recipeIdentity)
          throw Error('La receta MediaPipe cambió al reiniciar el seguimiento.');
        segment=clock.segment;
      }
      draw(decoded);
      const detected=detectedFrame(tracker.detect(canvas,clock.timestampUs/1000),width,height,clock.timestampUs/1e6,clock.index);
      const row=JSON.stringify({index:clock.index,timestamp_us:clock.timestampUs,segment_id:clock.segment,pts:clock.pts,
        clock_source:'container_pts',time_valid:true,...captureObservations(detected)});
      length+=row.length+1;
      if (length>MAX_CAPTURE_BYTES) throw Error('El JSON de puntos excede el tamaño admitido. Dividí el archivo antes de extraer.');
      rows.push(row);
      if (rows.length===source.frameCount || rows.length%15===0) onProgress(rows.length,source.frameCount);
    },{signal});
    const name=browserCaptureName(file.name || '') || 'Video local';
    const header=JSON.stringify({schema:BROWSER_FILE_SCHEMA,mode:'video',name,
      width,height,source:sourceMetadata(file,source,sha256,geometry),...(recipe ? {detector:recipe} : {})});
    const parts=[header.slice(0,-1),',"frames":['];
    for (const [index,row] of rows.entries()) {
      if (index) parts.push(',');
      parts.push(row);
    }
    parts.push(']}');
    return {name,frameCount:rows.length,sourceSha256:sha256,blob:new Blob(parts,{type:'application/json'})};
  } finally {
    tracker?.close();
    canvas.width=canvas.height=0;
  }
}
