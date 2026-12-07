import {MAX_BROWSER_FRAMES} from './browser-capture.mjs';

const FORMATS=['video/mp4;codecs=avc1','video/webm;codecs=vp8','video/webm','video/mp4'];
const MAX_DURATION_MS=55_000;
const MAX_BYTES=64*1024**2;
const CHUNK_MS=1000;
export const WIFI_TAKE_JOB_KEY='lsa-wifi-utterance-job';

export async function submitWifiTake(file,{signal,send=globalThis.fetch}={}) {
  const response=await send('/api/wifi-utterance',{method:'POST',body:file,cache:'no-store',signal});
  const job=await response.json().catch(()=>null);
  if (!response.ok) {
    const message=job?.error?.message ?? job?.error ?? job?.message;
    const error=new Error(typeof message==='string' ? message : `El motor local devolvió ${response.status}.`);
    error.status=response.status;
    throw error;
  }
  if (typeof job?.id!=='string' || !/^[a-f0-9]{32}$/u.test(job.id) || job.state!=='queued')
    throw Error('El motor local no devolvió un recibo de la toma válido.');
  return job;
}

function liveVideoTrack(stream) {
  return stream?.getVideoTracks()?.find(track=>track.readyState==='live');
}

function supportedFormats(Recorder) {
  return typeof Recorder?.isTypeSupported==='function' ? FORMATS.filter(type=>Recorder.isTypeSupported(type)) : [];
}

export function availableCameraRecording(stream, Recorder=globalThis.MediaRecorder) {
  return Boolean(liveVideoTrack(stream) && supportedFormats(Recorder).length);
}

/** Encode the camera track independently of the detector. The caller owns that track. */
export function startCameraRecording(stream,{maxDurationMs=MAX_DURATION_MS,maxBytes=MAX_BYTES,
  MediaRecorderClass=globalThis.MediaRecorder,MediaStreamClass=globalThis.MediaStream}={}) {
  const track=liveVideoTrack(stream), formats=supportedFormats(MediaRecorderClass);
  if (!track || !formats.length || typeof MediaStreamClass!=='function')
    throw Error('Este navegador no puede grabar el video de la cámara.');
  if (![maxDurationMs,maxBytes].every(limit=>Number.isSafeInteger(limit) && limit>0))
    throw new RangeError('Los límites de grabación de cámara deben ser positivos.');
  const {frameRate}=track.getSettings?.() ?? {};
  const duration=Number.isFinite(frameRate) && frameRate>0 ?
    Math.min(maxDurationMs,Math.floor(1000*(MAX_BROWSER_FRAMES-60)/frameRate)) : maxDurationMs;
  const videoOnly=new MediaStreamClass([track]);
  for (const mimeType of formats) {
    try {
      const recorder=new MediaRecorderClass(videoOnly,{mimeType,videoBitsPerSecond:4_000_000});
      return collectRecording(recorder,{mimeType,duration,maxBytes});
    } catch (error) {
      if (error.name!=='NotSupportedError') throw error;
    }
  }
  throw Error('Ningún formato de grabación de cámara pudo iniciarse en este dispositivo.');
}

function collectRecording(recorder,{mimeType,duration,maxBytes}) {
  const chunks=[];
  let bytes=0, timer, settled=false, endReason, resolve, reject;
  const done=new Promise((accept,fail)=>{resolve=accept;reject=fail;});

  function finish(value,error) {
    if (settled) return;
    settled=true;
    clearTimeout(timer);
    recorder.ondataavailable=recorder.onstop=recorder.onerror=null;
    chunks.length=0;
    if (error) reject(error);
    else resolve(value);
  }

  function stop(reason='stopped') {
    if (settled || endReason!==undefined) return done;
    endReason=reason;
    clearTimeout(timer);
    if (recorder.state!=='inactive') recorder.stop();
    return done;
  }

  recorder.ondataavailable=({data})=>{
    if (settled || !data?.size) return;
    bytes+=data.size;
    if (bytes>maxBytes) {
      if (recorder.state!=='inactive') recorder.stop();
      finish(null,Error('El video supera el límite local. Grabá una toma más corta.'));
      return;
    }
    chunks.push(data);
  };
  recorder.onstop=()=>{
    if (!bytes) {finish(null,Error('La cámara no llegó a grabar cuadros.'));return;}
    const type=recorder.mimeType || mimeType;
    const extension=type.toLowerCase().split(';',1)[0]==='video/mp4' ? 'mp4' : 'webm';
    finish({blob:new Blob(chunks,{type}),name:`video-de-camara.${extension}`,mimeType:type,
      reason:endReason ?? 'track-ended'});
  };
  recorder.onerror=event=>finish(null,event.error ?? Error('El navegador interrumpió la grabación.'));

  try {
    recorder.start(CHUNK_MS);
  } catch (error) {
    recorder.ondataavailable=recorder.onstop=recorder.onerror=null;
    throw error;
  }
  timer=setTimeout(()=>stop('limit'),duration);
  return {
    done,stop,
    cancel() {
      finish(null);
      if (recorder.state!=='inactive') recorder.stop();
    },
  };
}
