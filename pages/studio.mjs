import {createPoseDerivatives} from '../visualization_tools/lsa_tensor_studio/web/pose-derivatives.js';
import {createOpticalSampler} from '../visualization_tools/lsa_tensor_studio/web/hand-optics.js';
import {avatarModeFromRoute,createAvatarWorkspace,createStudioBridge} from '../visualization_tools/lsa_tensor_studio/web/studio-bridge.js';
import {setupCalibration} from './calibration.mjs';
import {setupCorpus} from './corpus-browser.mjs';
import {setupSigner} from './signer.mjs';
import {corpusNames} from './corpus.mjs';
import {frameAt,sequenceFrame} from './corpus-sequence.mjs';
import {predictionPanel} from './prediction.mjs';
import {createPoseLibrary} from './manus-poses.mjs';
import {setupAvatarRecording} from './record-viewport.mjs';
import {readCues,captionAt} from './subtitulos.mjs';
import {profileFromFrame,validateProfile,applyProfile} from './profiles.mjs';
import {demoDuration, demoFrame, detectedFrame, regionTensor, relationsFor} from './frames.mjs';

const byId = id => document.getElementById(id);
const showPrediction=predictionPanel(byId('prediction'));
const video = byId('source'), overlay = byId('overlay'), ctx = overlay.getContext('2d');
const sampledVideo = byId('sampled-video'), rgb = sampledVideo.getContext('2d', {alpha:false});
const play = byId('play'), seek = byId('seek'), region = byId('region'), status = byId('status');
const sourceButtons = {demo:byId('demo'), video:byId('open'), camera:byId('camera')};
const regionNames = {hand_left:'Mano izquierda',hand_right:'Mano derecha',palm_left:'Palma izquierda',
  palm_right:'Palma derecha',pose:'Cuerpo',torso:'Torso',face:'Rostro',mouth:'Boca',
  lip_upper:'Labio superior',lip_lower:'Labio inferior',eye_left:'Ojo izquierdo',eye_right:'Ojo derecho',
  brow_left:'Ceja izquierda',brow_right:'Ceja derecha',iris_left:'Iris izquierdo',iris_right:'Iris derecho'};
const components = ['pose','face','hand_left','hand_right'];
const colors = ['#9acde8','#f0b595','#7fe4bd','#f5a6d3'];
let model, signer, activeView, sourceLabel = '';
let modelLoading, modelError, characterReady=false;
const avatarState=new EventTarget();
const studio = createStudioBridge(byId('pane-manus'),{mount:byId('model'),getModel:()=>model});
const showAvatarMode=createAvatarWorkspace(byId('avatar-workspace'),view=>setAvatarView(view,true));
const recorder=setupAvatarRecording({getMode:()=>activeView,getModel:()=>model,studio,
  caption:()=>({frameIndex:String(frame?.frame_index??''),timestampUs:String(frame?.timestamp_us??''),text:byId('caption').textContent}),
  captionNode:byId('caption'),button:byId('record-avatar'),status:byId('record-status')});
const solver=createPoseDerivatives(), samplePixels=createOpticalSampler();
const calibration=setupCalibration(overlay,()=>frame,()=>{if(frame){plot(frame);showMeasurements(frame);}});
let lastOptical=-Infinity, costSamples=[], hubProvenance=null, personalProfile=null;
let sequence=null, sequenceTime=0;
let videoCallback=null, captureDelay=[], skippedSource=0, priorPresented=null;
let topology, canonical, poseLibrary, frame, mode, epoch=0, url, stream, tracker, factory, ready=false;
let frameIndex=0, demoTime=0, playing=false, previousWall=0, lastVideoTime=-1, animation=0, cues=[];
let clockWait;

function setAvatarView(view, syncUrl = false) {
  if (view === activeView) return;
  recorder.stop();
  activeView = view;
  showAvatarMode(view);
  studio.setVisible(view!=='puntos');
  const url = new URL(location.href);
  if (syncUrl) {
    url.searchParams.set('view','avatar');
    url.searchParams.set('modo',view);
    history.replaceState(null, '', url);
  }
  if (view!=='personaje') showSourceModel(url.searchParams);
  avatarState.dispatchEvent(new Event('change'));
  if (playing && mode==='sequence' && signer?.active) runClock();
}

function showSourceModel(params) {
  if (model) {
    model.update(frame,topology);
    model.resize();
    return;
  }
  if (modelLoading) return;
  const mount=byId('model');
  modelError=null;
  mount.textContent='Cargando el avatar 3D…';
  modelLoading=import('../visualization_tools/lsa_tensor_studio/web/model3d.js').then(async ({createModel3D})=>{
    if (activeView==='personaje') return;
    model=await createModel3D(mount);
    if (!model.supported) {
      modelError=Error('Avatar 3D requiere WebGL 2. Podés elegir Personaje MANUS.');
      return;
    }
    model.setView?.(params.get('vista'),params.get('angulo'));
    studio.syncModel();
    if (activeView!=='personaje') {
      model.update(frame,topology);
      model.resize();
    }
  }).catch(()=>{
    modelError=Error('No se pudo cargar el avatar 3D.');
    mount.textContent=modelError.message;
  }).finally(()=>{
    modelLoading=null;
    avatarState.dispatchEvent(new Event('change'));
  });
}
function stamp(s) {
  return Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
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
function display(input,continuous=playing) {
  const observation={...input, segment_id:mode==='sequence'?input.segment_id:epoch,
    playbackOnly:playing, relations:relationsFor(input,topology.relationships)};
  const f=solver.prepare(observation, epoch, personalProfile ? measures=>applyProfile(personalProfile,measures) : null);
  frame=f;
  if (activeView !== 'personaje') model?.update(f,topology);
  plot(f); matrix(); showMeasurements(f);
  const t=f.timestamp_us/1e6;
  byId('clock').textContent=stamp(t);
  seek.value=t;
  const caption=byId('caption');
  caption.textContent=captionAt(cues,t) || (signer?.active && !cues.length ? hubProvenance?.text || '' : '');
  caption.hidden=!caption.textContent;
  studio.update(f,sourceLabel,caption.textContent,playing && continuous,epoch);
  if (mode==='sequence') {
    byId('sequence-position').textContent=(f.index+1)+' / '+sequence.frames.length+' · '+t.toFixed(3)+' s'+(f.time_valid===false?' (estimado)':'');
    byId('prior-frame').disabled=f.index===0;
    byId('next-frame').disabled=f.index===sequence.frames.length-1;
  }
  byId('download').disabled=false;
}
function paintControls() {
  play.disabled=!ready || mode==='camera' || (sequence && sequence.frames.length===1);
  play.textContent=mode==='camera'?'En vivo':playing?'Pausar':'Reproducir';
  seek.disabled=!ready || mode==='camera' || (mode==='video' && !Number.isFinite(video.duration));
  seek.min=sequence ? sequence.frames[0].timestamp_us/1e6 : 0;
  seek.max=sequence ? sequence.frames.at(-1).timestamp_us/1e6 : mode==='demo'?demoDuration:Number.isFinite(video.duration)?video.duration:1;
  seek.step=sequence ? 'any' : '.01';
  byId('sequence-controls').hidden=mode!=='sequence';
  for (const [name,button] of Object.entries(sourceButtons)) button.setAttribute('aria-pressed',String(name===mode));
  sourceButtons.camera.textContent=mode==='camera'?'Cerrar cámara':'Usar cámara';
}
function sampleVideo(force=false, metadata=null) {
  const time=metadata?.mediaTime ?? video.currentTime;
  if (!tracker || video.seeking || video.readyState<2 || (!force && lastVideoTime===time)) return;
  lastVideoTime=time;
  const began=performance.now();
  if (sampledVideo.width!==video.videoWidth || sampledVideo.height!==video.videoHeight) {
    sampledVideo.width=video.videoWidth;
    sampledVideo.height=video.videoHeight;
  }
  rgb.drawImage(video,0,0);
  const result=tracker.detect(sampledVideo,began);
  const f=detectedFrame(result,sampledVideo.width,sampledVideo.height,time,frameIndex++);
  if(f.timestamp_us-lastOptical>=130000 || f.timestamp_us<lastOptical || force){
    const optical=samplePixels(sampledVideo,f);
    if(optical){f.hand_surface=optical.surface;f.optical_sections=optical.profiles;}
    lastOptical=f.timestamp_us;
  }
  display(f,!force);
  sampledVideo.hidden=false;
  const submitted=performance.now();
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
  clockWait?.abort();
  clockWait=null;
  cancelAnimationFrame(animation);
  stopVideoClock();
  video.pause();
  if (stream) for (const track of stream.getTracks()) track.stop();
  stream=null;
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
    const target=new URL(location.href);
    target.searchParams.delete('entrada'); history.replaceState(null,'',target);
  }
  recorder.stop();
  hubProvenance=null;sequence=null;solver.reset();calibration.reset();costSamples=[];lastOptical=-Infinity;
  showPrediction(null);
  captureDelay=[];skippedSource=0;priorPresented=null;
  byId('timing').textContent='Las mediciones de tiempo empiezan al abrir la cámara o un video.';
  ++epoch; ++seekGeneration; ready=false;playing=false;stopMedia();mode=name;frame=null;frameIndex=0;lastVideoTime=-1;previousWall=0;
  sourceLabel=label;
  seek.value=0;byId('clock').textContent='0:00';byId('caption').textContent='';byId('caption').hidden=true;byId('download').disabled=true;
  byId('clip-reference').textContent=''; byId('clip-reference').hidden=true;
  byId('matrix').textContent='—';components.forEach((_,i)=>byId('n'+i).textContent='—');
  cues=[];byId('subs').value='';byId('subStatus').textContent='';
  ctx.clearRect(0,0,overlay.width,overlay.height);
  if (activeView !== 'personaje') model?.update(null,topology);
  studio.update(null,sourceLabel,'');paintControls();
  return epoch;
}
function example(t){return demoFrame(canonical,t,poseLibrary,byId('exercise').value);}
function corpusReference(source) {
  hubProvenance=source;
  const ref=byId('clip-reference');
  ref.textContent=source.text ? (source.dataset==='lsa64'?'Etiqueta de clase · ':'Referencia del fragmento · ')+source.text : '';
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
    sourceLabel=corpusLabel(hubProvenance);
    if (frame) studio.update(frame,sourceLabel,captionAt(cues,frame.timestamp_us/1e6),playing,epoch);
  }
}
function openSequence(data,source,keepSigner=false) {
  const label=corpusLabel(source);
  select('sequence',label,keepSigner);
  sequence=data; ready=true; sequenceTime=data.frames[0].timestamp_us/1e6; cues=data.cues;
  showPrediction({...data,frames:data.frames.length});
  corpusReference(source); paintControls(); display(sequenceFrame(data,0));
  byId('subStatus').textContent=cues.length ? cues.length+' intervalos de la secuencia.' : '';
  status.textContent=label+' · '+(data.formatLabel || 'H553 local');
}
function showSequencePosition(t,force=false) {
  sequenceTime=t;
  const offset=frameAt(sequence.frames,Math.round(t*1e6));
  if (force || frame?.index!==offset) display(sequenceFrame(sequence,offset),!force);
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
  if (now-previousWall>=1000/15) {
    try {
      const elapsed=(now-previousWall)/1000;
      const stalled=activeView!=='puntos' && elapsed>0.25;
      if (mode==='demo') {
        demoTime=(demoTime+(stalled?1/15:elapsed))%demoDuration;
        display(example(demoTime));
      } else if (mode==='sequence') {
        const end=sequence.frames.at(-1).timestamp_us/1e6;
        const next=sequence.frames[frame.index+1]?.timestamp_us/1e6;
        const target=sequenceTime+elapsed;
        showSequencePosition(Math.min(end,stalled && Number.isFinite(next)?Math.min(target,next):target));
        if (sequenceTime>=end) {playing=false; runClock(); signer?.ended(); return;}
      } else sampleVideo();
    } catch (err) {fail(err);return;}
    previousWall=now;
  }
  animation=requestAnimationFrame(tick);
}
function runClock() {
  clockWait?.abort();
  clockWait=null;
  cancelAnimationFrame(animation);stopVideoClock();previousWall=0;
  if(!playing && frame)studio.update(frame,sourceLabel,byId('caption').textContent,false,epoch);
  if(playing && (mode==='video' || mode==='camera') && video.requestVideoFrameCallback)videoCallback=video.requestVideoFrameCallback(eachVideoFrame);
  else if(playing && mode==='sequence' && signer?.active) {
    const wait=new AbortController();
    clockWait=wait;
    prepareAvatar(wait.signal,false).then(()=>{
      if (wait.signal.aborted) return;
      clockWait=null;
      animation=requestAnimationFrame(tick);
    },error=>{
      if (!wait.signal.aborted) signer.playbackFailed(error);
    });
  }
  else if(playing)animation=requestAnimationFrame(tick);
  paintControls();
}
async function detector() {
  if (!factory) factory=import('../safari_prototype/site/landmarker.mjs').then(m=>m.loadLandmarkerFactory()).catch(error=>{factory=null;throw error;});
  return (await factory).open();
}
let seekGeneration=0;
async function resetAfterSeek() {
  if (mode!=='video' || !ready) return;
  const version=epoch, sequence=++seekGeneration;
  tracker?.close();tracker=null;
  try {
    const fresh=await detector();
    if (version!==epoch || sequence!==seekGeneration) {fresh.close();return;}
    tracker=fresh;sampleVideo(true);
  } catch (error) {if(version===epoch && sequence===seekGeneration) fail(error);}
}
async function startMedia(name,file,provenance=null) {
  const label=provenance ? corpusNames[provenance.dataset]+' · '+provenance.id : name==='camera'?'Cámara en vivo':file.name;
  const version=select(name,provenance ? corpusLabel(provenance) : label);
  if (provenance) corpusReference(provenance);
  status.textContent=name==='camera'?'Solicitando acceso a la cámara…':'Abriendo video…';
  try {
    if (name==='camera') {
      if (!navigator.mediaDevices?.getUserMedia) throw Error('Este navegador no ofrece acceso a la cámara.');
      const input=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:'user',width:{ideal:640},height:{ideal:480}}});
      if(version!==epoch){input.getTracks().forEach(t=>t.stop());return;}
      stream=input;video.srcObject=stream;
      stream.getVideoTracks()[0]?.addEventListener('ended',()=>{if(version===epoch)showDemo('La cámara se desconectó.');},{once:true});
      await video.play();
    } else {
      url=URL.createObjectURL(file); video.src=url;
    }
    if (version!==epoch) return;
    video.hidden=false;
    status.textContent='Cargando MediaPipe en este dispositivo…';
    const fresh=await detector();
    if (version!==epoch) {fresh.close();return;}
    tracker=fresh;ready=true;playing=name==='camera';
    status.textContent=name==='camera'?'Cámara en vivo · procesamiento local':label;
    sampleVideo(true);runClock();
  } catch (err) {if(version===epoch) fail(err);}
}
play.onclick=async()=>{
  if (!ready || mode==='camera') return;
  if(mode==='video') {
    try {if(video.paused) await video.play();else video.pause();}
    catch(err){status.textContent='No se pudo reproducir el video. '+err.message;}
  } else {
    if (mode==='sequence' && !playing && frame.index===sequence.frames.length-1) showSequencePosition(sequence.frames[0].timestamp_us/1e6);
    playing=!playing;runClock();
  }
};
video.onplay=()=>{if(mode==='video' && ready){playing=true;runClock();}};
video.onpause=video.onended=()=>{if(mode==='video' && ready){playing=false;runClock();}};
video.onloadeddata=()=>{if(mode==='video' && ready){try{sampleVideo(true);paintControls();}catch(err){fail(err);}}};
video.ondurationchange=()=>{if(mode==='video')paintControls();};
video.onseeked=resetAfterSeek;
video.onerror=()=>{if(mode==='video' && url && video.error)fail(Error('El navegador no pudo decodificar este video.'));};
seek.oninput=()=>{
  if(mode==='demo') {demoTime=Number(seek.value);display(example(demoTime),false);previousWall=0;}
  if(mode==='sequence') {showSequencePosition(Number(seek.value),true);previousWall=0;}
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
    byId('subStatus').textContent=cues.length?cues.length+' intervalos cargados.':'No se encontraron intervalos SRT o VTT.';
    if(frame)display(frame);
  } catch {if(version===epoch)byId('subStatus').textContent='No se pudo leer el archivo.';}
};
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden)return;
  if (signer?.active) signer.suspend();
  if(mode==='camera'){showDemo('Cámara cerrada al salir de la página.');return;}
  if(mode==='video')video.pause();
  playing=false;runClock();
});
window.addEventListener('pagehide',()=>{signer?.leave();++epoch;ready=false;recorder.stop(true);stopMedia();});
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
window.addEventListener('message',event=>{
  if (event.origin!==location.origin || event.data?.type!=='lsa:ready' ||
      event.source!==byId('pane-manus').querySelector('iframe')?.contentWindow) return;
  characterReady=true; avatarState.dispatchEvent(new Event('change'));
});
async function prepareAvatar(signal, firstClip) {
  signal.throwIfAborted();
  await new Promise((resolve,reject)=>{
    const clean=()=>{
      clearTimeout(timer);
      avatarState.removeEventListener('change',check);
      signal.removeEventListener('abort',abort);
    };
    const check=()=>{
      if (activeView!=='personaje' && modelError) {clean();reject(modelError);return;}
      if ((activeView!=='personaje' && !model?.supported) || (activeView!=='puntos' && !characterReady)) return;
      clean();resolve();
    };
    const abort=()=>{clean();reject(signal.reason);};
    const timer=setTimeout(()=>{clean();reject(Error('El avatar sigue cargando. Volvé a intentar.'));},90000);
    avatarState.addEventListener('change',check);
    signal.addEventListener('abort',abort,{once:true});
    check();
  });
  signal.throwIfAborted();
  const iframe=activeView==='puntos' ? null : byId('pane-manus').querySelector('iframe');
  const follow=iframe?.contentDocument?.getElementById('followCapture');
  if (follow?.getAttribute('aria-pressed')==='false') follow.click();
  if (firstClip && matchMedia('(max-width:820px)').matches) {
    const character=activeView==='personaje';
    const canvas=character ? iframe?.contentDocument?.getElementById('avCanvas') : byId('model').querySelector('canvas');
    if (!canvas) return;
    const box=canvas.getBoundingClientRect();
    const top=character ? iframe.getBoundingClientRect().top+iframe.clientTop+box.top : box.top;
    const viewport=window.visualViewport;
    const height=viewport?.height || innerHeight, offset=viewport?.offsetTop || 0;
    const visible=Math.max(0,Math.min(top+box.height,offset+height)-Math.max(top,offset));
    if (visible<Math.min(box.height,height)*.8)
      window.scrollBy({top:top-offset-Math.max(0,(height-box.height)/2),behavior:'instant'});
  }
}
function openSigner() {
  const label='Voz a señas';
  select('signer',label,true); status.textContent=label;
  const target=new URL(location.href); target.searchParams.set('entrada','voz'); history.replaceState(null,'',target);
  signer.enter();
}
try {
  for(const button of Object.values(sourceButtons))button.disabled=true;
  [topology,canonical]=await Promise.all([json('topology.json'),json('canonical-face.json')]);
  poseLibrary=createPoseLibrary(await json('manus-poses.json'));
  for(const [key,label] of Object.entries(regionNames)) region.add(new Option(label,key));
  const query=new URLSearchParams(location.search);
  const exercise=byId('exercise');
  if(Array.from(exercise.options).some(option=>option.value===query.get('ejercicio')))exercise.value=query.get('ejercicio');
  const catalog=setupCorpus({openVideo:(file,source)=>startMedia('video',file,source),openSequence,sourceVersion:()=>epoch,
    refreshReference:getRow=>{refreshCorpusReference(getRow);signer?.refresh();}});
  signer=setupSigner({catalog,prepareAvatar,
    resetPlayer:()=>{if (mode==='sequence' && signer.active) {
      select('signer','Voz a señas',true); status.textContent='Voz a señas';
    }},
    playClip:({data,source})=>{openSequence(data,source,true);playing=true;runClock();}
  });
  byId('source-signer').disabled=false;
  byId('source-signer').onclick=()=>{if (signer.active) showDemo();else openSigner();};
  setAvatarView(avatarModeFromRoute(query));
  if (query.get('entrada')==='voz') openSigner();
  else showDemo();
  const start=Number(query.get('t'));
  if(mode==='demo' && Number.isFinite(start) && start>0){
    demoTime=Math.min(start,demoDuration);display(example(demoTime));
  }
  for(const button of Object.values(sourceButtons))button.disabled=false;
} catch (error) {status.textContent='Error al abrir el explorador. '+error.message;}

