import {createPoseDerivatives} from '../visualization_tools/lsa_tensor_studio/web/pose-derivatives.js';
import {playAvatar} from '../visualization_tools/lsa_tensor_studio/web/avatar-motion.js';
import {createOpticalSampler} from '../visualization_tools/lsa_tensor_studio/web/hand-optics.js';
import {mountRsiPanel} from '../visualization_tools/lsa_tensor_studio/web/rsi-panel.js';
import {normalizeAvatarRoute,createAvatarWorkspace,createStudioBridge} from '../visualization_tools/lsa_tensor_studio/web/studio-bridge.js';
import {setupCalibration} from './calibration.mjs';
import {setupCorpus} from './corpus-browser.mjs';
import {setupSigner} from './signer.mjs';
import {corpusNames} from './corpus.mjs';
import {frameAt,readSequence,sequenceFrame} from './corpus-sequence.mjs';
import {predictionPanel} from './prediction.mjs';
import {createPoseLibrary} from './manus-poses.mjs';
import {setupAvatarRecording} from './record-viewport.mjs';
import {readCues,captionAt} from './subtitulos.mjs';
import {profileFromFrame,validateProfile,applyProfile} from './profiles.mjs';
import {demoDuration, demoFrame, detectedFrame, regionTensor, relationsFor} from './frames.mjs';
import {createBrowserCapture,tryCaptureRate} from './browser-capture.mjs';
import {setupBrowserBatch,submitBrowserBatchToStudio} from './browser-batch.mjs';
import {setupBrowserTensorExport} from './browser-tensor-export.mjs';
import {setupBodyMotion} from './body-motion-panel.mjs';
import {setupPooledMotion} from './pooled-motion-panel.mjs';
import {setupRgbHandEvidence} from './rgb-hand-evidence.mjs';
import {setupWorldTransition,validateWorldTransitions} from './world-transition.mjs';
import {createLiveAvatarClock} from './live-avatar-clock.mjs';

const byId = id => document.getElementById(id);
const showPrediction=predictionPanel(byId('prediction'));
const bodyMotion=setupBodyMotion(byId('body-motion'));
const pooledMotion=setupPooledMotion(byId('pooled-motion'));
const rgbHandEvidence=setupRgbHandEvidence(byId('rgb-hand-evidence'));
const worldTransition=setupWorldTransition(byId('world-transition'));
mountRsiPanel(byId('rsi-panel'));
const video = byId('source'), overlay = byId('overlay'), ctx = overlay.getContext('2d');
const sampledVideo = byId('sampled-video'), rgb = sampledVideo.getContext('2d', {alpha:false});
const play = byId('play'), seek = byId('seek'), region = byId('region'), status = byId('status');
const sourceButtons = {demo:byId('demo'), video:byId('open'), camera:byId('camera')};
const capturePanel = byId('browser-capture'), captureButton = byId('capture-points');
const extractMp4 = byId('extract-mp4');
const captureDownload = byId('capture-points-download'), captureStatus = byId('capture-points-status');
const captureTensors = byId('capture-points-tensors');
const sourceCapturePanel=byId('camera-source-capture'), sourceRecord=byId('camera-source-record');
const sourceDownload=byId('camera-source-download'), sourceOpen=byId('camera-source-open');
const sourcePreview=byId('camera-source-preview'), sourceSubmit=byId('camera-source-submit');
const canSendRecordedTake=document.body.hasAttribute('data-wifi-capture');
const sourceRecordStatus=byId('camera-source-status');
const regionNames = {hand_left:'Mano izquierda',hand_right:'Mano derecha',palm_left:'Palma izquierda',
  palm_right:'Palma derecha',pose:'Cuerpo',torso:'Torso',face:'Rostro',mouth:'Boca',
  lip_upper:'Labio superior',lip_lower:'Labio inferior',eye_left:'Ojo izquierdo',eye_right:'Ojo derecho',
  brow_left:'Ceja izquierda',brow_right:'Ceja derecha',iris_left:'Iris izquierdo',iris_right:'Iris derecho'};
const components = ['pose','face','hand_left','hand_right'];
const colors = ['#9acde8','#f0b595','#7fe4bd','#f5a6d3'];
const initialRoute = new URLSearchParams(location.search);
let model, signer;
let modelLoading, modelError;
const avatarState=new EventTarget();
const studio = createStudioBridge({mount:byId('model'),getModel:()=>model,
  initialFocus:initialRoute.get('vista'),onFocus:view=>{
    const url=normalizeAvatarRoute(new URL(location.href));
    url.searchParams.set('vista',view);
    history.replaceState(null,'',url);
  }});
createAvatarWorkspace(byId('avatar-workspace'),studio);
const recorder=setupAvatarRecording({getModel:()=>model,
  caption:()=>({frameIndex:String(frame?.frame_index??''),timestampUs:String(frame?.timestamp_us??''),text:byId('caption').textContent}),
  captionNode:byId('caption'),button:byId('record-avatar'),status:byId('record-status'),
  mode:byId('record-mode'),receiptButton:byId('record-key'),getProvenance:()=>({
    kind:mode, package_id:sequence?.package_id ?? hubProvenance?.package_id ?? null,
    clip_id:hubProvenance?.id ?? null,dataset:hubProvenance?.dataset ?? null,
    split:hubProvenance?.split ?? null,local_role:hubProvenance?.local_role ?? null,
    catalog_commit:hubProvenance?.catalog_commit ?? null,
    points_sha256:sequence?.points_sha256 ?? hubProvenance?.points_sha256 ?? null,
    source_video_sha256:sequence?.source_video_sha256 ?? hubProvenance?.source_video_sha256 ?? null,
    tensor_index_sha256:sequence?.tensor_index_sha256 ?? null,
    pose_git_sha1:hubProvenance?.pose_git_sha1 ?? null,
    reference_text:sequence?.text || hubProvenance?.text || null,
  })});
const solver=createPoseDerivatives(), samplePixels=createOpticalSampler();
const calibration=setupCalibration(overlay,()=>frame,()=>{if(frame){plot(frame);showMeasurements(frame);}});
let lastOptical=-Infinity, costSamples=[], hubProvenance=null, personalProfile=null;
let sequence=null, sequenceTime=0, sequenceSpeed=1;
let videoCallback=null, captureDelay=[], skippedSource=0, priorPresented=null;
let topology, canonical, poseLibrary, frame, mode, epoch=0, url, stream, tracker, factory, ready=false;
let frameIndex=0, demoTime=0, playing=false, previousWall=0, lastVideoTime=-1, animation=0, cues=[];
let externalCues=false;
let clockWait, stopSequenceClock;
let pointRecording, completedCapture, captureName;
let mediaFile, offlineRun, batchControl, batchEpoch;
let sourceRecorderModule, loadingSourceRecorder, cameraRecording, recordedCamera, recordedCameraUrl, sourceTransfer;
let cameraWorker, cameraBootstrap, cameraSample, queuedCameraSample;
const sampleObservers=new Set();
const liveAvatar=createLiveAvatarClock({
  targetHz:()=>model?.presentationRate?.() ?? 60,
  draw:(visual,observation)=>model?.update(visual,topology,observation),
});

const captureMessages = {
  limit:'Se alcanzó el límite de cuadros.',
  memory:'Se alcanzó el límite de tamaño.',
  resolution:'Cambió la resolución de la fuente.',
  clock:'Retrocedió el reloj de la fuente.',
  detector:'Cambió el proceso de detección. Se guardó el tramo anterior.',
  seek:'Cambió la posición del video.',
  end:'Terminó el video.',
  source:'Cambió la fuente.',
};
function updateCaptureControls() {
  const available=ready && (mode==='camera' || mode==='video');
  const isMov=mediaFile && (/\.mov$/i.test(mediaFile.name) || mediaFile.type==='video/quicktime');
  const offlineAvailable=available && mode==='video' && mediaFile && (isMov || /\.mp4$/i.test(mediaFile.name) || mediaFile.type==='video/mp4');
  capturePanel.hidden=!available && !completedCapture;
  captureButton.disabled=!available || Boolean(offlineRun || batchControl || sourceTransfer);
  captureButton.textContent=pointRecording ? 'Detener captura de puntos' : 'Capturar puntos H553';
  extractMp4.hidden=!offlineAvailable && !offlineRun;
  extractMp4.disabled=Boolean(pointRecording || batchControl);
  extractMp4.textContent=offlineRun ? 'Cancelar extracción' : `Extraer ${isMov ? 'MOV' : 'MP4'} completo`;
  captureDownload.disabled=!completedCapture || Boolean(offlineRun);
  captureTensors.disabled=captureDownload.disabled;
  const cameraReady=ready && mode==='camera' && Boolean(stream);
  sourceCapturePanel.hidden=!cameraReady && !cameraRecording && !recordedCamera && !sourceRecordStatus.textContent;
  sourceRecord.hidden=!cameraReady;
  sourceRecord.disabled=!cameraReady || Boolean(batchControl || loadingSourceRecorder || cameraRecording?.stopping || sourceTransfer)
    || !sourceRecorderModule?.availableCameraRecording(stream);
  sourceRecord.textContent=cameraRecording ? 'Detener grabación de video' : 'Grabar video fuente';
  sourceDownload.hidden=!recordedCamera;
  sourceOpen.hidden=!recordedCamera;
  sourceOpen.disabled=Boolean(cameraRecording || offlineRun || batchControl || sourceTransfer);
  sourceOpen.textContent=recordedCamera?.type.startsWith('video/mp4') && typeof VideoDecoder==='function'
    ? 'Extraer todos los cuadros de la toma' : 'Abrir grabación';
  sourceSubmit.hidden=!canSendRecordedTake || !recordedCamera;
  sourceSubmit.disabled=Boolean(sourceTransfer || cameraRecording || offlineRun || batchControl || pointRecording);
}

async function loadSourceRecorder() {
  if (sourceRecorderModule || loadingSourceRecorder || typeof MediaRecorder!=='function') return;
  loadingSourceRecorder=import('./camera-source-recording.mjs');
  try {sourceRecorderModule=await loadingSourceRecorder;}
  catch {sourceRecorderModule=null;}
  finally {loadingSourceRecorder=null;updateCaptureControls();}
}

function finishCameraRecording(reason) {
  if (!cameraRecording || cameraRecording.stopping) return;
  cameraRecording.stopping=true;
  cameraRecording.session.stop(reason);
  updateCaptureControls();
}

sourceRecord.onclick=async()=>{
  if (cameraRecording) {finishCameraRecording('user');return;}
  if (mode!=='camera' || !ready || !sourceRecorderModule?.availableCameraRecording(stream) || batchControl) return;
  try {
    const session=sourceRecorderModule.startCameraRecording(stream);
    cameraRecording={session,stopping:false};
    sourceRecordStatus.textContent='Grabando video de cámara en este dispositivo…';
    updateCaptureControls();
    const {blob,name,reason}=await session.done;
    if (cameraRecording?.session!==session) return;
    recordedCamera=new File([blob],name,{type:blob.type});
    sourcePreview.pause();
    if (recordedCameraUrl) URL.revokeObjectURL(recordedCameraUrl);
    recordedCameraUrl=URL.createObjectURL(recordedCamera);
    sourcePreview.src=recordedCameraUrl;
    sourcePreview.hidden=false;
    sourceRecordStatus.textContent=(reason==='limit' ? 'Se alcanzó el límite de la toma. ' : '')+
      `Video listo · ${(blob.size/1048576).toLocaleString('es-AR',{maximumFractionDigits:1})} MiB.`;
    if (canSendRecordedTake) {
      sourceRecordStatus.textContent+=' Revisá la toma antes de enviarla a la PC.';
    } else if (!recordedCamera.type.startsWith('video/mp4')) {
      sourceRecordStatus.textContent+=' Abrilo en el Estudio de PC para extraer cada cuadro.';
    }
  } catch (error) {
    sourceRecordStatus.textContent=error.message;
  } finally {
    cameraRecording=null;
    updateCaptureControls();
  }
};

sourceDownload.onclick=()=>{
  if (!recordedCamera) return;
  const link=document.createElement('a');
  link.href=URL.createObjectURL(recordedCamera);
  link.download=recordedCamera.name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
};

sourceOpen.onclick=async()=>{
  const take=recordedCamera;
  if (!take || cameraRecording || offlineRun || batchControl) return;
  await startMedia('video',take);
  if (ready && mediaFile===take && take.type.startsWith('video/mp4')
      && typeof VideoDecoder==='function' && typeof EncodedVideoChunk==='function') {
    await extractActiveVideo();
  }
};
sourceSubmit.onclick=async()=>{
  if (!canSendRecordedTake || sourceSubmit.disabled || !recordedCamera || sourceTransfer) return;
  const control=new AbortController();
  sourceTransfer=control;
  sourcePreview.pause();
  sourceRecordStatus.textContent='Copiando el video fuente a la PC…';
  updateCaptureControls();
  try {
    const job=await sourceRecorderModule.submitWifiTake(recordedCamera,{signal:control.signal});
    control.signal.throwIfAborted();
    try { sessionStorage.setItem(sourceRecorderModule.WIFI_TAKE_JOB_KEY,job.id); }
    catch {
      sourceRecordStatus.textContent='La PC recibió la toma. Abrí Consulta para ver el paquete cuando termine.';
      return;
    }
    location.assign('/#module-lsa-espanol');
  } catch (error) {
    if (!control.signal.aborted) sourceRecordStatus.textContent=error.message+' La toma sigue en esta vista previa.';
  } finally {
    sourceTransfer=undefined;
    updateCaptureControls();
  }
};
function finishPointRecording(reason) {
  if (!pointRecording) return;
  const {capture, mode:recordedMode, previousRate} = pointRecording;
  pointRecording=null;
  if (recordedMode==='video' && previousRate!==null) video.playbackRate=previousRate;
  const blob=capture.finish();
  const prefix=captureMessages[reason] ? captureMessages[reason]+' ' : '';
  if (blob) {
    completedCapture={blob,mode:recordedMode};
    captureStatus.textContent=prefix+capture.count+' cuadros listos para descargar.';
  } else {
    captureStatus.textContent=prefix+'Se necesitan al menos dos cuadros para guardar la captura.';
  }
  updateCaptureControls();
}
captureButton.onclick=async()=>{
  if (batchControl || sourceTransfer) return;
  if (pointRecording) {finishPointRecording();return;}
  if (!ready || !tracker || (mode!=='video' && mode!=='camera')) return;
  const active={capture:createBrowserCapture(captureName,mode,tracker.recipe),mode,
    previousRate:mode==='video' ? tryCaptureRate(video) : null};
  pointRecording=active;
  captureStatus.textContent=mode==='camera' ? 'Capturando puntos en este dispositivo…'
    : active.previousRate!==null ? 'Capturando puntos con reproducción lenta para procesar más cuadros.'
    : 'Capturando puntos a la velocidad disponible en este navegador.';
  updateCaptureControls();
  if (mode==='video' && video.paused) {
    try {await video.play();}
    catch {
      if (pointRecording!==active) return;
      finishPointRecording();
      captureStatus.textContent='No se pudo iniciar la reproducción del video.';
    }
  }
};
async function extractActiveVideo() {
  if (offlineRun) {offlineRun.abort();return;}
  if (!ready || mode!=='video' || !mediaFile || pointRecording || batchControl) return;
  if (typeof VideoDecoder!=='function' || typeof EncodedVideoChunk!=='function') {
    captureStatus.textContent='La extracción completa requiere WebCodecs. Podés capturar mientras se reproduce el video.';
    return;
  }
  const control=new AbortController(), source=mediaFile;
  offlineRun=control;
  ++seekGeneration;
  video.pause();
  tracker?.close();tracker=null;
  paintControls();
  captureStatus.textContent='Leyendo el índice original del archivo…';
  try {
    const {extractOfflineH553}=await import('./offline-video.mjs');
    const capture=await extractOfflineH553(source,{signal:control.signal,createDetector:detector,
      onProgress:(count,total)=>{
        if (offlineRun===control) captureStatus.textContent=`Extrayendo cuadros originales · ${count} de ${total}`;
      }});
    if (offlineRun!==control) return;
    control.signal.throwIfAborted();
    const wire=JSON.parse(await capture.blob.text());
    control.signal.throwIfAborted();
    if (offlineRun!==control) return;
    const points=readSequence(wire,null);
    offlineRun=null;
    completedCapture={...capture,mode:'archivo',original:source};
    openSequence(points,{id:wire.name,text:''});
    captureStatus.textContent=`${capture.frameCount} cuadros con PTS originales listos para descargar.`;
  } catch (error) {
    if (offlineRun!==control) return;
    offlineRun=null;
    captureStatus.textContent=control.signal.aborted ? 'Extracción cancelada.' : error.message;
    paintControls();
    void resetAfterSeek();
  }
}
extractMp4.onclick=extractActiveVideo;
captureDownload.onclick=()=>{
  if (!completedCapture) return;
  const link=document.createElement('a');
  link.href=URL.createObjectURL(completedCapture.blob);
  link.download='lsa-captura-navegador-'+completedCapture.mode+'.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
};

function showSourceModel() {
  if (model) {
    model.update(frame ?? (mode==='signer' ? example(0) : null),topology);
    model.resize();
    return;
  }
  if (modelLoading) return;
  const mount=byId('model');
  modelError=null;
  mount.textContent='Cargando Avatar 2.0…';
  modelLoading=import('../visualization_tools/lsa_tensor_studio/web/model3d.js').then(async ({createModel3D})=>{
    model=await createModel3D(mount,{takeSource:avatarTakeSource,canonicalFace:canonical,
      renderNeutralFace:()=>Boolean(signer?.active && mode==='sequence')});
    if (!model.supported) {
      modelError=Error('No se pudo inicializar el renderizador de Avatar 2.0.');
      return;
    }
    studio.syncModel(initialRoute.get('angulo'));
    placeSignerAvatarControls(mode==='signer' || signer?.active);
    model.update(frame ?? (mode==='signer' ? example(0) : null),topology);
    model.resize();
  }).catch(()=>{
    modelError=Error('No se pudo cargar Avatar 2.0.');
    mount.textContent=modelError.message;
  }).finally(()=>{
    modelLoading=null;
    avatarState.dispatchEvent(new Event('change'));
  });
}

function avatarTakeSource({duringPreparation = false} = {}) {
  const active=sequence, profile=personalProfile;
  if (!active) return null;
  if (playing && !duringPreparation) throw new Error('Pausá la reproducción para encuadrar la toma.');
  return {
    identity:active, profile,
    count:active.frames.length,
    adjustProfile:profile ? measures=>applyProfile(profile,measures) : null,
    readFrames:(start,end)=>Array.from({length:end-start},(_,i)=>sequenceFrame(active,start+i)),
  };
}

function stamp(s, precise=false) {
  const minutes=String(Math.floor(s/60));
  const time=minutes+':'+String(Math.floor(s%60)).padStart(2,'0');
  if (!precise) return time;
  return time.padStart(5,'0')+'.'+String(Math.floor(s*100)%100).padStart(2,'0');
}
function matrix() {
  const cov = frame && regionTensor(frame,topology.regions[region.value]).covariance;
  byId('matrix').textContent = cov ? cov.map(row => row.map(n=>n.toFixed(5)).join('    ')).join('\n') : 'Sin puntos suficientes';
}
function plot(f) {
  const w=480, h=Math.max(1,Math.round(w*f.height/f.width));
  if (overlay.width!==w || overlay.height!==h) {overlay.width=w;overlay.height=h;}
  ctx.clearRect(0,0,w,h);
  const lineGroups = [['pose'],['face_oval','mouth','eye_left','eye_right','brow_left','brow_right'],['hand_left'],['hand_right']];
  for (const [group,keys] of lineGroups.entries()) {
    ctx.strokeStyle=ctx.fillStyle=colors[group];
    ctx.lineWidth=group===1?.85:1.7;
    ctx.beginPath();
    for (const key of keys) for (const [a,b] of topology.edges[key]) {
      if (!f.usable[a] || !f.usable[b]) continue;
      ctx.moveTo(f.xy[a][0]*w,f.xy[a][1]*h); ctx.lineTo(f.xy[b][0]*w,f.xy[b][1]*h);
    }
    ctx.stroke();
    const observed=topology.components[components[group]].filter(i=>f.usable[i]);
    byId('n'+group).textContent=observed.length;
    for (const i of observed) {
      const p=f.xy[i], size=group===1?1.15:2.65;
      ctx.fillRect(p[0]*w-size/2,p[1]*h-size/2,size,size);
    }
  }
  calibration.paint(ctx);
}
function showMeasurements(f) {
  const ref=calibration.reference;
  const hand=region.value.endsWith('_right')?532:511;
  const a=f.xy[hand+5], b=f.xy[hand+17];
  const distance=a&&b?Math.hypot((a[0]-b[0])*f.width/f.height,a[1]-b[1]):null;
  byId('measurement').textContent=ref && distance?'Distancia proyectada índice–meñique ('+(hand===511?'izq.':'der.')+') · '+(distance*ref.mm_per_image_height).toFixed(1)+' mm.':'';
}
function display(input,{render=true}={}) {
  const observation={...input, segment_id:mode==='sequence'?input.segment_id:epoch,
    playbackOnly:playing, relations:relationsFor(input,topology.relationships)};
  const f=solver.prepare(observation, epoch, personalProfile ? measures=>applyProfile(personalProfile,measures) : null);
  frame=f;
  studio.updateSource(epoch);
  if(render)model?.update(f,topology);
  plot(f); matrix(); showMeasurements(f);
  const t=f.timestamp_us/1e6;
  byId('clock').textContent=stamp(t,signer?.active);
  seek.value=t;
  const caption=byId('caption');
  const clockOffset=externalCues && byId('subs-original-time').checked ? (sequence?.source_start_us ?? 0)/1e6 : 0;
  const editorialCaption=signer?.active && !cues.length && hubProvenance?.reference_kind!=='track_review';
  caption.textContent=captionAt(cues,t+clockOffset) || (editorialCaption ? hubProvenance?.text || '' : '');
  caption.hidden=!caption.textContent;
  if (mode==='sequence') {
    bodyMotion.showFrame(f.index);
    pooledMotion.showFrame(f.index);
    rgbHandEvidence.showFrame(input);
    worldTransition.showFrame(f.index);
    byId('sequence-position').textContent=(f.index+1)+' / '+sequence.frames.length+' · '+t.toFixed(3)+' s'+(f.time_valid===false?' (estimado)':'');
    byId('prior-frame').disabled=f.index===0;
    byId('next-frame').disabled=f.index===sequence.frames.length-1;
  }
  if (signerCustomizing) updateSignerObservations();
  byId('download').disabled=false;
  return f;
}
function paintControls() {
  play.disabled=!ready || Boolean(offlineRun || batchControl) || mode==='camera' || (sequence && sequence.frames.length===1);
  play.textContent=mode==='camera'?'En vivo':playing?'Pausar':'Reproducir';
  seek.disabled=!ready || Boolean(offlineRun || batchControl) || mode==='camera' || (mode==='video' && !Number.isFinite(video.duration));
  seek.min=sequence ? sequence.frames[0].timestamp_us/1e6 : 0;
  seek.max=sequence ? sequence.frames.at(-1).timestamp_us/1e6 : mode==='demo'?demoDuration:Number.isFinite(video.duration)?video.duration:1;
  seek.step=sequence ? 'any' : '.01';
  byId('signer-duration').textContent=stamp(sequence ? Number(seek.max) : 0,true);
  byId('signer-viewer-badge').textContent=sequence ? 'Repertorio' : 'Vista previa';
  byId('sequence-controls').hidden=mode!=='sequence';
  for (const [name,button] of Object.entries(sourceButtons)) button.setAttribute('aria-pressed',String(name===mode));
  sourceButtons.camera.textContent=mode==='camera'?'Cerrar cámara':'Usar cámara';
  updateCaptureControls();
}
function drawCameraSample(image,width,height) {
  if (sampledVideo.width!==width || sampledVideo.height!==height) {
    sampledVideo.width=width;
    sampledVideo.height=height;
  }
  rgb.drawImage(image,0,0,width,height);
}

function showDetection(result,{time,metadata,force,began,detectionStarted,detectionFinished,recording}) {
  const f=detectedFrame(result,sampledVideo.width,sampledVideo.height,time,frameIndex++);
  f.clock_source=Number.isFinite(metadata?.mediaTime) ? 'browser_media_time' : 'browser_current_time';
  f.presented_frames=Number.isInteger(metadata?.presentedFrames) ? metadata.presentedFrames : null;
  if (pointRecording && pointRecording===recording) {
    const reason=pointRecording.capture.append(f);
    if (reason) finishPointRecording(reason);
  }
  if(f.timestamp_us-lastOptical>=130000 || f.timestamp_us<lastOptical || force){
    const optical=samplePixels(sampledVideo,f);
    if(optical){f.hand_surface=optical.surface;f.optical_sections=optical.profiles;}
    lastOptical=f.timestamp_us;
  }
  const smooth=mode==='camera' && playing && !force;
  const observation=display(f,{render:!smooth});
  sampledVideo.hidden=false;
  const submitted=performance.now();
  if (smooth) liveAvatar.offer({...observation,time_valid:f.clock_source==='browser_media_time'},submitted);
  for (const listener of sampleObservers) listener({now:detectionFinished,detectorMs:detectionFinished-detectionStarted,
    sourceTimestampUs:f.timestamp_us,execution:cameraWorker?'worker_cpu':'main_cpu'});
  costSamples.push(submitted-began);
  if(mode==='camera' && Number.isFinite(metadata?.captureTime) && metadata.captureTime<=began){
    captureDelay.push(submitted-metadata.captureTime);
    if(captureDelay.length>120)captureDelay.shift();
  }
  if(Number.isInteger(metadata?.presentedFrames)){
    if(priorPresented!==null)skippedSource+=Math.max(0,metadata.presentedFrames-priorPresented-1);
    priorPresented=metadata.presentedFrames;
  }
  if(costSamples.length>120)costSamples.shift();
  if(frameIndex%8===1){
    const times=[...costSamples].sort((a,b)=>a-b);
    const delays=[...captureDelay].sort((a,b)=>a-b);
    byId('timing').textContent='Detección y envío al visor · mediana '+times[Math.floor(times.length*.5)].toFixed(1)+' ms · P90 '+times[Math.floor(times.length*.9)].toFixed(1)+' ms ('+times.length+' cuadros).'+
      (priorPresented===null?'':' Cuadros presentados entre muestras y omitidos: '+skippedSource+'.')+
      (delays.length?' Cámara a envío al visor · mediana '+delays[Math.floor(delays.length/2)].toFixed(1)+' ms.':'');
  }
}

async function fallbackCameraWorker(owner) {
  if (cameraWorker!==owner || tracker!==owner) return;
  const version=epoch;
  finishPointRecording('detector');
  liveAvatar.reset();
  queuedCameraSample?.image.close();queuedCameraSample=null;
  owner.close();
  cameraWorker=tracker=null;
  try {
    const fresh=await detector();
    if (version!==epoch) {fresh.close();return;}
    tracker=fresh;
    status.textContent='Cámara en vivo · procesamiento local';
  } catch (error) {
    if (version===epoch) fail(error);
  }
}

async function sampleCameraWorker(owner,sample) {
  cameraSample=sample;
  try {
    sample.detectionStarted=performance.now();
    let result;
    try {result=await owner.detect(sample.image.clone(),sample.time*1000);}
    catch {await fallbackCameraWorker(owner);return;}
    sample.detectionFinished=performance.now();
    if (cameraWorker!==owner || cameraSample!==sample) return;
    drawCameraSample(sample.image,sample.image.displayWidth,sample.image.displayHeight);
    showDetection(result,sample);
  } catch (error) {
    if (cameraWorker===owner) fail(error);
  } finally {
    sample.image.close();
    if (cameraSample===sample) {
      cameraSample=null;
      const next=queuedCameraSample;
      if (cameraWorker===owner && next) {
        queuedCameraSample=null;
        void sampleCameraWorker(owner,next);
      }
    }
  }
}

function sampleVideo(force=false, metadata=null) {
  const time=metadata?.mediaTime ?? video.currentTime;
  if (!tracker || video.seeking || video.readyState<2 || !Number.isFinite(time) || lastVideoTime===time) return;
  lastVideoTime=time;
  const sample={time,metadata,force,began:performance.now(),recording:pointRecording};
  const width=video.videoWidth, height=video.videoHeight;
  if (cameraWorker) {
    try {sample.image=new VideoFrame(video,{timestamp:Math.round(time*1e6)});}
    catch {void fallbackCameraWorker(cameraWorker);return;}
    if (cameraSample) {
      queuedCameraSample?.image.close();
      queuedCameraSample=sample;
    } else void sampleCameraWorker(cameraWorker,sample);
    return;
  }
  drawCameraSample(video,width,height);
  sample.detectionStarted=performance.now();
  const result=tracker.detect(sampledVideo,time*1000);
  sample.detectionFinished=performance.now();
  showDetection(result,sample);
}
function stopVideoClock(){
  if(videoCallback!==null)video.cancelVideoFrameCallback(videoCallback);
  videoCallback=null;
}
function eachVideoFrame(now, metadata){
  videoCallback=null;
  if(!ready || !playing || mode==='demo')return;
  try {sampleVideo(false,metadata);}
  catch(error){fail(error);return;}
  videoCallback=video.requestVideoFrameCallback(eachVideoFrame);
}
function stopMedia() {
  liveAvatar.reset();
  clockWait?.abort();
  clockWait=null;
  stopSequenceClock?.();
  stopSequenceClock=null;
  cancelAnimationFrame(animation);
  stopVideoClock();
  video.pause();
  finishCameraRecording('source-changed');
  if (stream) for (const track of stream.getTracks()) track.stop();
  stream=null;
  cameraBootstrap?.abort();
  cameraBootstrap=null;
  queuedCameraSample?.image.close();queuedCameraSample=null;
  cameraSample=null;
  cameraWorker=null;
  tracker?.close(); tracker=null;
  video.srcObject=null;
  video.removeAttribute('src'); video.load();video.hidden=true;
  sampledVideo.hidden=true;
  if (url) URL.revokeObjectURL(url);
  url=null;
}
function select(name, label, keepSigner=false) {
  if (signer?.active && !keepSigner) {
    signer.leave();
    setSignerScreen(false);
    const target=new URL(location.href);
    target.searchParams.delete('entrada'); history.replaceState(null,'',target);
  }
  recorder.stop();
  finishPointRecording('source');
  offlineRun?.abort();offlineRun=null;mediaFile=null;
  batchControl?.abort();
  hubProvenance=null;sequence=null;solver.reset();calibration.reset();costSamples=[];lastOptical=-Infinity;
  showPrediction(null);
  bodyMotion.setSequence(null);
  pooledMotion.setSequence(null);
  rgbHandEvidence.setSequence(null);
  worldTransition.setSequence(null);
  captureDelay=[];skippedSource=0;priorPresented=null;
  byId('timing').textContent='Las mediciones de tiempo empiezan al abrir la cámara o un video.';
  ++epoch; ++seekGeneration; ready=false;playing=false;stopMedia();mode=name;frame=null;frameIndex=0;lastVideoTime=-1;previousWall=0;
  seek.value=0;byId('clock').textContent=stamp(0,keepSigner);byId('caption').textContent='';byId('caption').hidden=true;byId('download').disabled=true;
  byId('clip-reference').textContent=''; byId('clip-reference').hidden=true;
  byId('matrix').textContent='—';components.forEach((_,i)=>byId('n'+i).textContent='—');
  cues=[];externalCues=false;byId('subs').value='';byId('subStatus').textContent='';
  byId('original-caption-clock').hidden=true;byId('subs-original-time').checked=false;
  ctx.clearRect(0,0,overlay.width,overlay.height);
  model?.update(name==='signer' ? example(0) : null,topology);
  studio.updateSource(null);paintControls();
  if (signerCustomizing) updateSignerObservations();
  return epoch;
}
function example(t){return demoFrame(canonical,t,poseLibrary,byId('exercise').value);}
function corpusReference(source) {
  hubProvenance=source;
  const ref=byId('clip-reference');
  const label=source.reference_kind==='track_review' ? 'Texto editorial con atribución pendiente · '
    : source.dataset==='lsa64' ? 'Etiqueta de clase · ' : 'Referencia del fragmento · ';
  ref.textContent=source.text ? label+source.text : '';
  ref.hidden=!ref.textContent;
}
function corpusLabel(source) {
  const label=(corpusNames[source.dataset] || 'Captura propia')+' · '+source.id;
  return source.dataset==='lsa64' && source.text ? label+' · Clase '+source.class_id+' · '+source.text : label;
}
function refreshCorpusReference(getRow) {
  if (!hubProvenance) return;
  const row=getRow(hubProvenance.dataset,hubProvenance.id);
  if (row?.text && row.text!==hubProvenance.text) {
    corpusReference({...hubProvenance,text:row.text});
  }
}
function openSequence(data,source,keepSigner=false,speed=1) {
  validateWorldTransitions(data);
  const label=corpusLabel(source);
  select('sequence',label,keepSigner);
  sequence=data; ready=true; sequenceTime=data.frames[0].timestamp_us/1e6; sequenceSpeed=speed; cues=data.cues;
  bodyMotion.setSequence(data);
  pooledMotion.setSequence(data);
  rgbHandEvidence.setSequence(data);
  worldTransition.setSequence(data);
  const hasOrigin=Number.isSafeInteger(data.source_start_us) && data.source_start_us>0;
  byId('original-caption-clock').hidden=!hasOrigin;byId('subs-original-time').checked=hasOrigin;
  showPrediction({...data,frames:data.frames.length});
  corpusReference(source); paintControls(); display(sequenceFrame(data,0));
  byId('subStatus').textContent=cues.length ? cues.length+' intervalos de la secuencia.' : '';
  status.textContent=label+' · '+(data.formatLabel || 'H553 local');
}
function showSequencePosition(t,force=false,{seek=false}={}) {
  if (force) seekGeneration++;
  if (seek) model?.resetHandHistory();
  sequenceTime=t;
  const offset=frameAt(sequence.frames,Math.round(t*1e6));
  if (force || frame?.index!==offset) display(sequenceFrame(sequence,offset));
}
function showDemo(message='Ejemplo sintético · '+byId('exercise').selectedOptions[0].textContent) {
  select('demo','Ejemplo · '+byId('exercise').selectedOptions[0].textContent);
  demoTime=0;ready=true;display(example(0));paintControls();status.textContent=message;
}
function fail(err) {
  const reason=err.name==='NotAllowedError'?'Permiso de cámara denegado.':err.name==='NotFoundError'?'No se encontró una cámara.':err.message;
  showDemo(reason+' Podés seguir con el ejemplo.');
}
function tick(now) {
  if (!ready || !playing) return;
  if (previousWall===0) previousWall=now;
  const target=mode==='demo' ? model?.presentationRate?.() ?? 60 : 15;
  if (now-previousWall>=1000/target-.5) {
    try {
      const elapsed=(now-previousWall)/1000;
      if (mode==='demo') {
        demoTime=(demoTime+elapsed)%demoDuration;
        display(example(demoTime));
      } else sampleVideo();
    } catch (err) {fail(err);return;}
    previousWall=now;
  }
  animation=requestAnimationFrame(tick);
}
function startSequenceClock(){
  const active=sequence;
  if(!active || !frame || !playing)return;
  avatarState.dispatchEvent(new Event('sequence-start'));
  const raw=index=>({...sequenceFrame(active,index),playbackOnly:true});
  stopSequenceClock=playAvatar({
    frame:{...frame,playbackOnly:true},length:active.frames.length,speed:sequenceSpeed,
    targetHz:()=>model?.presentationRate?.() ?? 60,
    readFrames:async(start,end)=>Array.from({length:end-start},(_,i)=>raw(start+i)),
    frameDuration:index=>{
      const a=active.frames[index], b=active.frames[index+1];
      return a && b ? (b.timestamp_us-a.timestamp_us)/1000 : 1000/30;
    },
    draw:visual=>model?.update(visual.interpolated ? visual : frame,topology,frame),
    commit:(rawFrame,options)=>{
      sequenceTime=rawFrame.timestamp_us/1e6;
      display(rawFrame,options);
    },
    finish:error=>{
      playing=false;
      runClock();
      if(error) {
        if(signer?.active)signer.playbackFailed(error);
        else status.textContent=error.message;
      } else signer?.ended();
    },
  });
}
function runClock() {
  if(playing)model?.cancelTakeFit();
  if (mode!=='camera' || !playing) liveAvatar.reset();
  clockWait?.abort();
  clockWait=null;
  const wasSequencePlaying=Boolean(stopSequenceClock);
  stopSequenceClock?.();
  stopSequenceClock=null;
  cancelAnimationFrame(animation);stopVideoClock();previousWall=0;
  if(playing && (mode==='video' || mode==='camera') && video.requestVideoFrameCallback)videoCallback=video.requestVideoFrameCallback(eachVideoFrame);
  else if(playing && mode==='sequence' && signer?.active) {
    const wait=new AbortController();
    clockWait=wait;
    prepareAvatar(wait.signal,false).then(async()=>{
      wait.signal.throwIfAborted();
      await model.fitTakeSource(avatarTakeSource({duringPreparation:true}),{signal:wait.signal,automatic:true});
      if (wait.signal.aborted) return;
      clockWait=null;
      startSequenceClock();
    }).catch(error=>{
      if (!wait.signal.aborted) signer.playbackFailed(error);
    });
  }
  else if(playing && mode==='sequence')startSequenceClock();
  else if(playing)animation=requestAnimationFrame(tick);
  else if(wasSequencePlaying && mode==='sequence' && frame){
    frame={...frame,playbackOnly:false};
    model?.update(frame,topology,frame);
  }
  paintControls();
}
async function detector() {
  if (!factory) factory=import('../safari_prototype/site/landmarker.mjs').then(m=>m.loadLandmarkerFactory()).catch(error=>{factory=null;throw error;});
  return (await factory).open();
}

async function cameraDetector(version) {
  if (![globalThis.OffscreenCanvas,globalThis.VideoFrame,globalThis.Worker].every(api=>typeof api==='function')) return null;
  const controller=new AbortController();
  cameraBootstrap=controller;
  try {
    const {openCameraWorker}=await import('./camera-h553-client.mjs');
    if (version!==epoch) return null;
    return await openCameraWorker({signal:controller.signal});
  } catch {
    return null;
  } finally {
    if (cameraBootstrap===controller) cameraBootstrap=null;
  }
}
let seekGeneration=0;
async function resetAfterSeek() {
  if (mode!=='video' || !ready || offlineRun || batchControl) return;
  const version=epoch, sequence=++seekGeneration;
  tracker?.close();tracker=null;
  try {
    const fresh=await detector();
    if (version!==epoch || sequence!==seekGeneration) {fresh.close();return;}
    tracker=fresh;lastVideoTime=-1;priorPresented=null;
    model?.resetHandHistory();
    sampleVideo(true);
  } catch (error) {if(version===epoch && sequence===seekGeneration) fail(error);}
}
async function startMedia(name,file,provenance=null) {
  const label=provenance ? corpusNames[provenance.dataset]+' · '+provenance.id : name==='camera'?'Cámara en vivo':file.name;
  const version=select(name,provenance ? corpusLabel(provenance) : label);
  mediaFile=name==='video' ? file : null;
  captureName=name==='camera' ? 'Captura de cámara' : file.name || 'Video local';
  if (provenance) corpusReference(provenance);
  status.textContent=name==='camera'?'Solicitando acceso a la cámara…':'Abriendo video…';
  try {
    if (name==='camera') {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw Error(window.isSecureContext ? 'Este navegador no ofrece acceso a la cámara.'
          : 'La cámara del navegador requiere HTTPS. Podés abrir un video de este dispositivo.');
      }
      const input=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:'user',width:{ideal:1280},height:{ideal:720}}});
      if(version!==epoch){input.getTracks().forEach(t=>t.stop());return;}
      stream=input;video.srcObject=stream;
      stream.getVideoTracks()[0]?.addEventListener('ended',()=>{if(version===epoch)showDemo('La cámara se desconectó.');},{once:true});
      await video.play();
      void loadSourceRecorder();
    } else {
      url=URL.createObjectURL(file); video.src=url;
    }
    if (version!==epoch) return;
    video.hidden=false;
    status.textContent='Cargando MediaPipe en este dispositivo…';
    const worker=name==='camera' ? await cameraDetector(version) : null;
    if (version!==epoch) {worker?.close();return;}
    const fresh=worker || await detector();
    if (version!==epoch) {fresh.close();return;}
    tracker=fresh;cameraWorker=worker;ready=true;playing=name==='camera';
    status.textContent=name==='camera'?'Cámara en vivo · procesamiento local':label;
    sampleVideo(true);runClock();
  } catch (err) {if(version===epoch) fail(err);}
}
play.onclick=async()=>{
  if (!ready || offlineRun || batchControl || mode==='camera') return;
  if(mode==='video') {
    try {if(video.paused) await video.play();else video.pause();}
    catch(err){status.textContent='No se pudo reproducir el video. '+err.message;}
  } else {
    if (mode==='sequence' && !playing && frame.index===sequence.frames.length-1) showSequencePosition(sequence.frames[0].timestamp_us/1e6);
    playing=!playing;runClock();
  }
};
video.onplay=()=>{if(mode==='video' && ready){playing=true;runClock();}};
video.onpause=()=>{if(mode==='video' && ready){playing=false;runClock();}};
video.onended=()=>{if(mode==='video' && ready){finishPointRecording('end');playing=false;runClock();}};
video.onloadeddata=()=>{if(mode==='video' && ready){try{sampleVideo(true);paintControls();}catch(err){fail(err);}}};
video.ondurationchange=()=>{if(mode==='video')paintControls();};
video.onseeking=()=>{if(mode==='video')finishPointRecording('seek');};
video.onseeked=resetAfterSeek;
video.onerror=()=>{if(mode==='video' && url && video.error)fail(Error('El navegador no pudo decodificar este video.'));};
seek.oninput=()=>{
  if(mode==='demo') {demoTime=Number(seek.value);display(example(demoTime));previousWall=0;}
  if(mode==='sequence') {showSequencePosition(Number(seek.value),true,{seek:true});runClock();}
};
for (const [id,delta] of [['prior-frame',-1],['next-frame',1]]) byId(id).onclick=()=>{
  if (!sequence) return;
  playing=false; runClock();
  const index=Math.max(0,Math.min(sequence.frames.length-1,frame.index+delta));
  showSequencePosition(sequence.frames[index].timestamp_us/1e6,true);
};
seek.onchange=()=>{if(mode==='video' && ready)video.currentTime=Number(seek.value);};
byId('demo').onclick=()=>showDemo();
function refreshProfile(){
  model?.cancelTakeFit(true);
  solver.reset();
  if(frame){const next={...frame};delete next.anthropometry;delete next.avatar_derivative;display(next);}
}
byId('load-profile').onchange=async e=>{
  const file=e.target.files[0];if(!file)return;
  try{personalProfile=validateProfile(JSON.parse(await file.text()));refreshProfile();byId('profile-status').textContent='Perfil aplicado a esta toma y las siguientes.';}
  catch(err){byId('profile-status').textContent=err.message;}
  e.target.value='';
};
byId('clear-profile').onclick=()=>{personalProfile=null;refreshProfile();byId('profile-status').textContent='Medición independiente por toma.';};
byId('save-profile').onclick=()=>{
  try{
    const data=profileFromFrame(frame),a=document.createElement('a');a.download='perfil-anatomico-lsa.json';
    a.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
    byId('profile-status').textContent='Perfil descargado.';
  }catch(err){byId('profile-status').textContent=err.message;}
};
byId('exercise').onchange=()=>showDemo();
byId('open').onclick=()=>byId('file').click();
byId('file').onchange=()=>{const file=byId('file').files[0];byId('file').value='';if(file)startMedia('video',file);};
byId('camera').onclick=()=>{if(mode==='camera')showDemo();else startMedia('camera');};
region.onchange=()=>{matrix();if(frame)showMeasurements(frame);};
byId('download').onclick=()=>{
  if(!frame)return;
  const tensors=Object.fromEntries(Object.entries(topology.regions).map(([name,ids])=>[name,regionTensor(frame,ids)]));
  const result={format:'lsa-pages-frame-v1',source:mode,synthetic:mode==='demo',time_unit:'us',
    covariance_units:'squared image heights',relation_units:'image heights',frame,tensors,
    calibration:calibration.reference, repos_train:hubProvenance?.dataset ? hubProvenance : null,
    local_sequence:hubProvenance && !hubProvenance.dataset ? hubProvenance : null,
    subtitle:captionAt(cues,frame.timestamp_us/1e6) || null};
  const blob=new Blob([JSON.stringify(result)],{type:'application/json'});
  const link=document.createElement('a');link.href=URL.createObjectURL(blob);
  link.download='lsa-'+mode+'-'+frame.timestamp_us+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),10000);
};
let subRequest=0;
byId('subs').onchange=async()=>{
  const file=byId('subs').files[0], version=epoch, request=++subRequest;if(!file)return;
  try {
    const text=await file.text();
    if(version!==epoch || request!==subRequest)return;
    cues=readCues(text);
    externalCues=true;
    byId('subStatus').textContent=cues.length?cues.length+' intervalos cargados.':'No se encontraron intervalos SRT o VTT.';
    if(frame)display(frame);
  } catch {if(version===epoch)byId('subStatus').textContent='No se pudo leer el archivo.';}
};
byId('subs-original-time').onchange=()=>{if (frame && externalCues) display(frame);};
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden)return;
  if (signer?.active) signer.suspend();
  if(mode==='camera'){showDemo('Cámara cerrada al salir de la página.');return;}
  if(mode==='video'){finishPointRecording();video.pause();}
  playing=false;runClock();
});
window.addEventListener('pagehide',event=>{
  offlineRun?.abort();
  sourceTransfer?.abort();
  if (!event.persisted && recordedCameraUrl) URL.revokeObjectURL(recordedCameraUrl);
  signer?.leave();++epoch;ready=false;
  bodyMotion.setSequence(null);pooledMotion.setSequence(null);rgbHandEvidence.setSequence(null);worldTransition.setSequence(null);recorder.stop(true);stopMedia();
});
window.addEventListener('pageshow',e=>{
  if (!e.persisted || !canonical) return;
  if (signer && new URLSearchParams(location.search).get('entrada')==='voz') openSigner();
  else showDemo();
});
async function json(name) {
  const response=await fetch(new URL(name,import.meta.url));
  if(!response.ok)throw Error('No se pudo cargar '+name);
  return response.json();
}
async function prepareAvatar(signal, firstClip) {
  signal.throwIfAborted();
  await new Promise((resolve,reject)=>{
    const clean=()=>{
      clearTimeout(timer);
      avatarState.removeEventListener('change',check);
      signal.removeEventListener('abort',abort);
    };
    const check=()=>{
      if (modelError) {clean();reject(modelError);return;}
      if (!model?.supported) return;
      clean();resolve();
    };
    const abort=()=>{clean();reject(signal.reason);};
    const timer=setTimeout(()=>{clean();reject(Error('El avatar sigue cargando. Volvé a intentar.'));},90000);
    avatarState.addEventListener('change',check);
    signal.addEventListener('abort',abort,{once:true});
    check();
  });
  signal.throwIfAborted();
  if (firstClip && matchMedia('(max-width:820px)').matches) {
    const canvas=byId('model').querySelector('canvas');
    if (!canvas) return;
    const box=canvas.getBoundingClientRect();
    const top=box.top;
    const viewport=window.visualViewport;
    const height=viewport?.height || innerHeight, offset=viewport?.offsetTop || 0;
    const visible=Math.max(0,Math.min(top+box.height,offset+height)-Math.max(top,offset));
    if (visible<Math.min(box.height,height)*.8)
      window.scrollBy({top:top-offset-Math.max(0,(height-box.height)/2),behavior:'instant'});
  }
}
const signerMenu=byId('signer-menu');
const signerNavigation=byId('signer-navigation');
const signerResultsToggle=byId('signer-results-toggle');
const signerAvatarOptions=byId('signer-avatar-options');
const signerCustomize=byId('signer-customize');
const signerAppearance=byId('signer-appearance');
const appearanceControls=byId('signer-appearance-controls');
const appearanceTools=byId('signer-appearance-tools');
const observedFields = [
  [byId('signer-observed-left'), 511, 532], [byId('signer-observed-right'), 532, 553],
  [byId('signer-observed-face'), 33, 511],
];
let signerCustomizing=false, appearanceWasOpen=false;

function updateSignerObservations() {
  const usable=mode==='sequence' && !frame?.interpolated ? frame?.usable : null;
  for (const [output,start,end] of observedFields) {
    let count=0;
    if (usable) for (let slot=start; slot<end; slot++) count+=Number(Boolean(usable[slot] && frame.xy[slot]));
    const text=usable ? `${count} / ${end-start}` : '—';
    if (output.textContent!==text) output.textContent=text;
  }
}

function placeSignerAvatarControls(active) {
  const avatar=byId('model').querySelector('.model3d-tool');
  if (!avatar) return;
  const framing=byId('avatar-workspace-framing').closest('.avatar-workspace-bar');
  const find=selector=>avatar.querySelector(selector) ?? signerAvatarOptions.querySelector(selector);
  const toolbar=find('.model3d-toolbar'), foot=find('.model3d-foot');
  const appearance=toolbar.querySelector('.model3d-appearance') ?? appearanceControls.querySelector('.model3d-appearance');
  const frames=byId('sequence-controls'), reference=byId('clip-reference');
  const viewer=byId('active-viewer');
  const recording=viewer.querySelector('.avatar-record') ?? signerAvatarOptions.querySelector('.avatar-record');
  signerCustomize.hidden=!active || signerCustomizing || !appearance;
  if (active && signerCustomizing && appearance) {
    if (appearance.parentElement!==appearanceControls) appearanceWasOpen=appearance.open;
    appearanceControls.append(appearance,framing);
    appearance.open=true;
    signerAvatarOptions.append(toolbar,foot,frames,reference,recording);
    appearanceTools.append(signerAvatarOptions);
    return;
  }
  if (appearance?.parentElement===appearanceControls) {
    toolbar.append(appearance);
    appearance.open=appearanceWasOpen;
  }
  if (signerAvatarOptions.parentElement!==viewer) viewer.append(signerAvatarOptions);
  if (active) signerAvatarOptions.append(framing,toolbar,foot,frames,reference,recording);
  else if (toolbar.parentElement===signerAvatarOptions) {
    byId('avatar-workspace').prepend(framing);
    avatar.prepend(toolbar);
    avatar.append(foot);
    byId('caption').before(frames);
    byId('caption').after(reference,recording);
    signerAvatarOptions.open=false;
  }
}

function setSignerCustomization(active) {
  signerCustomizing=active;
  document.body.classList.toggle('signer-customizing',active);
  signerAppearance.hidden=!active;
  byId('signer-title').textContent=active ? 'Personalizar el avatar' : 'Español a LSA';
  byId('signer-intro-text').textContent=active
    ? 'Ajustá la apariencia y el encuadre para ver manos, muñecas y expresión facial durante la secuencia.'
    : 'Escribí o dictá en español, revisá la frase y reproducí la referencia completa en Avatar 2.0.';
  byId('viewer-title').textContent=active ? 'Vista del señante' : 'Avatar 2.0';
}
signerCustomize.onclick=()=>{
  setSignerCustomization(true);
  placeSignerAvatarControls(true);
  updateSignerObservations();
  model.resize();
  byId('signer-title').focus();
};
byId('signer-appearance-back').onclick=()=>{
  setSignerCustomization(false);
  placeSignerAvatarControls(true);
  model.resize();
  signerCustomize.focus();
};
byId('signer-forest-look').onclick=()=>model?.applyForestLook();
function setSignerMenu(open) {
  signerMenu.setAttribute('aria-expanded',String(open));
  signerNavigation.classList.toggle('is-open',open);
}
function setSignerResults(open) {
  document.body.classList.toggle('signer-results-open',open);
  signerResultsToggle.setAttribute('aria-expanded',String(open));
  signerResultsToggle.textContent=open?'Ocultar datos de la referencia':'Ver datos de la referencia';
  if (open) byId('results-title').focus();
}
function setSignerScreen(active) {
  document.body.classList.toggle('signer-screen',active);
  if (!active && signerCustomizing) setSignerCustomization(false);
  document.title=active ? 'Español a LSA · Estudio LSA' : 'Explorador de señas · Extrae Visualiza';
  byId('viewer-title').textContent=active ? 'Avatar 2.0' : 'Visualización';
  placeSignerAvatarControls(active);
  setSignerMenu(false);
  setSignerResults(false);
}
signerMenu.onclick=()=>setSignerMenu(signerMenu.getAttribute('aria-expanded')!=='true');
signerResultsToggle.onclick=()=>setSignerResults(signerResultsToggle.getAttribute('aria-expanded')!=='true');
signerNavigation.addEventListener('keydown',event=>{
  if (event.key!=='Escape' || signerMenu.getAttribute('aria-expanded')!=='true') return;
  setSignerMenu(false);
  signerMenu.focus();
});
signerNavigation.querySelector('[aria-current=page]').onclick=event=>{
  event.preventDefault();
  if (signerMenu.getAttribute('aria-expanded')==='true') {
    setSignerMenu(false);
    signerMenu.focus();
  }
};
if (['/explorar/','/explorar/index.html'].includes(location.pathname)) {
  for (const link of document.querySelectorAll('[data-studio-home]')) link.href='/';
  for (const item of document.querySelectorAll('[data-studio-navigation]')) item.hidden=false;
}
function openSigner() {
  const label='Español a LSA';
  model?.prepareSigningView?.();
  studio.setFocus('avatar');
  setSignerScreen(true);
  select('signer',label,true); status.textContent=label;
  const target=new URL(location.href); target.searchParams.set('entrada','voz'); history.replaceState(null,'',target);
  signer.enter();
}
try {
  for(const button of Object.values(sourceButtons))button.disabled=true;
  [topology,canonical]=await Promise.all([json('topology.json'),json('canonical-face.json')]);
  poseLibrary=createPoseLibrary(await json('manus-poses.json'));
  for(const [key,label] of Object.entries(regionNames)) region.add(new Option(label,key));
  const query=initialRoute;
  const exercise=byId('exercise');
  if(Array.from(exercise.options).some(option=>option.value===query.get('ejercicio')))exercise.value=query.get('ejercicio');
  const catalog=setupCorpus({openVideo:(file,source)=>startMedia('video',file,source),openSequence,sourceVersion:()=>epoch,
    refreshReference:getRow=>{refreshCorpusReference(getRow);signer?.refresh();}});
  signer=setupSigner({catalog,prepareAvatar,
    resetPlayer:()=>{if (mode==='sequence' && signer.active) {
      select('signer','Español a LSA',true); status.textContent='Español a LSA';
    }},
    playClip:({data,source},speed)=>{openSequence(data,source,true,speed);playing=true;runClock();}
  });
  byId('source-signer').disabled=false;
  byId('source-signer').onclick=()=>{if (signer.active) showDemo();else openSigner();};
  byId('signer-back').onclick=()=>{
    showDemo();
    byId('source-signer').focus();
  };
  const canonicalRoute=normalizeAvatarRoute(new URL(location.href));
  if(canonicalRoute.href!==location.href)history.replaceState(null,'',canonicalRoute);
  showSourceModel();
  if (query.get('entrada')==='voz') openSigner();
  else showDemo();
  const start=Number(query.get('t'));
  if(mode==='demo' && Number.isFinite(start) && start>0){
    demoTime=Math.min(start,demoDuration);display(example(demoTime));
  }
  const exportTensors=setupBrowserTensorExport(byId('browser-tensor-export'));
  captureTensors.onclick=()=>{if (completedCapture) exportTensors([completedCapture]);};
  setupBrowserBatch(byId('browser-batch'),{createDetector:detector,onTensors:exportTensors,
    onImport:document.body.hasAttribute('data-estudio-local') ? async (captures,onProgress,options)=>{
      await submitBrowserBatchToStudio(captures,onProgress,options);
      location.assign('/#source-title');
    } : null,
    onStart(control){
      if (offlineRun) throw Error('Terminá la extracción del archivo abierto para iniciar el lote.');
      if (mode==='camera') showDemo('Cámara cerrada para extraer el lote.');
      finishPointRecording();
      batchControl=control;batchEpoch=epoch;
      if (mode==='video') {++seekGeneration;video.pause();tracker?.close();tracker=null;}
      playing=false;runClock();
    },
    onEnd(control){
      if (batchControl!==control) return;
      batchControl=null;paintControls();
      if (epoch===batchEpoch) void resetAfterSeek();
    },
    async onOpen(entry){
      const version=epoch;
      const sequence=readSequence(JSON.parse(await entry.blob.text()),null);
      if (version===epoch && !batchControl) openSequence(sequence,{id:entry.name,text:''});
    },
  });
  for(const button of Object.values(sourceButtons))button.disabled=false;
} catch (error) {status.textContent='Error al abrir el explorador. '+error.message;}

if (initialRoute.get('diagnostico') === '1') {
  import('./mobile-diagnostics.mjs').then(({mountMobileDiagnostics})=>mountMobileDiagnostics({
    anchor:byId('explorer-workspace'), video,
    getAvatar:()=>byId('model').querySelector('.model3d-tool'),
    getState:()=>({mode,playing,epoch,seekGeneration,sequenceSpeed,
      sourceTimestampUs:mode==='sequence' ? frame?.timestamp_us : null}),
    getSequence:()=>sequence,
    subscribeSequenceStart(listener){avatarState.addEventListener('sequence-start',listener);},
    subscribeSamples(listener){sampleObservers.add(listener);return ()=>sampleObservers.delete(listener);},
  })).catch(error=>{status.textContent='No se pudo abrir el diagnóstico móvil. '+error.message;});
}

