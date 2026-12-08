import {localDigest} from './local-digest.mjs';

const stimulusName=/^estimulo-([a-f0-9]{24})\.(webm|mp4)$/;
const maxVideos=20;
const maxBytes=64*1024*1024;
export const readerCodePattern=/^[A-Za-z0-9_-]{1,32}$/;

function identify(file) {
  const match=stimulusName.exec(file.name);
  if (!match) throw Error('Elegí los videos con nombre estimulo- seguido de su identificador, en WebM o MP4.');
  if (!file.size || file.size>maxBytes) throw Error('Cada video debe tener contenido y pesar hasta 64 MiB.');
  return {stimulus_id:match[1],format:match[2],file};
}

async function videoHash({file,format}) {
  const data=await file.arrayBuffer(), prefix=new Uint8Array(data,0,Math.min(data.byteLength,8));
  const isVideo=format==='webm'
    ? [0x1a,0x45,0xdf,0xa3].every((byte,i)=>byte===prefix[i])
    : [0x66,0x74,0x79,0x70].every((byte,i)=>byte===prefix[i+4]);
  if (!isVideo) throw Error('Hay un archivo cuyo contenido no coincide con el formato de video indicado.');
  if (!crypto.subtle) return localDigest(data,'SHA-256');
  const digest=await crypto.subtle.digest('SHA-256',data);
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export async function prepareStimuli(files) {
  if (!files.length || files.length>maxVideos) throw Error('Elegí entre 1 y 20 videos por lectura.');
  const selected=files.map(identify);
  if (new Set(selected.map(item=>item.stimulus_id)).size!==selected.length)
    throw Error('Cada identificador debe aparecer una sola vez en esta lectura.');
  const prepared=[];
  for (const item of selected) prepared.push({...item,video_sha256:await videoHash(item)});
  return prepared;
}

export function shuffleStimuli(stimuli) {
  const shuffled=[...stimuli], value=new Uint32Array(1);
  for (let i=shuffled.length-1;i>0;i--) {
    const limit=2**32-2**32%(i+1);
    do {crypto.getRandomValues(value);} while (value[0]>=limit);
    const j=value[0]%(i+1);
    [shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];
  }
  return shuffled;
}

export function completePlayback(played,duration) {
  if (!Number.isFinite(duration) || duration<=0 || !played.length) return false;
  let covered=0;
  for (let index=0;index<played.length;index++) {
    covered+=Math.max(0,Math.min(duration,played.end(index))-Math.max(0,played.start(index)));
  }
  return duration-covered<=Math.min(.12,duration*.04);
}

function setupReader() {
  const $=id=>document.getElementById(id);
  const setup=$('session-select'), files=$('stimulus-files'), start=$('session-start');
  const reading=$('reading'), video=$('reading-video'), form=$('reading-response'), answer=$('reading-answer');
  const position=$('reading-position'), status=$('reading-status'), done=$('reading-done');
  const code=$('reader-code');
  const pausedWhileHidden='El video quedó en pausa. Reproducilo para seguir viendo el estímulo.';
  let stimuli=[],responses=[],url,readerCode=null,playbackComplete=false;

  function releaseVideo() {
    video.pause();video.removeAttribute('src');video.load();
    if(url) URL.revokeObjectURL(url);
    url=null;
  }
  function present() {
    releaseVideo();
    playbackComplete=false;
    form.reset();status.textContent='';
    position.textContent=`Estímulo ${responses.length+1} de ${stimuli.length}`;
    const {file,format}=stimuli[responses.length];
    url=URL.createObjectURL(file.slice(0,file.size,`video/${format}`));
    video.src=url;
    position.focus();
  }
  setup.onsubmit=async event=>{
    event.preventDefault();
    start.disabled=files.disabled=true;
    status.textContent='Preparando las huellas de los videos…';
    try{
      stimuli=shuffleStimuli(await prepareStimuli(Array.from(files.files)));
      readerCode=readerCodePattern.test(code.value) ? code.value.toLowerCase() : null;
      responses=[];setup.hidden=done.hidden=true;reading.hidden=false;present();
    }catch(error){status.textContent=error.message;}
    finally{start.disabled=files.disabled=false;}
  };
  video.onerror=()=>{
    if(url) status.textContent='Este navegador no pudo reproducir el video. Podés indicarlo en tu respuesta.';
  };
  function guardVisibility() {
    if (!url || video.paused) return;
    if (document.hidden) {
      video.pause();
      status.textContent=pausedWhileHidden;
    } else if (status.textContent===pausedWhileHidden) status.textContent='';
  }
  document.addEventListener('visibilitychange',guardVisibility);
  video.addEventListener('play',guardVisibility);
  video.addEventListener('ended',()=>{
    if (!document.hidden) playbackComplete ||= completePlayback(video.played,video.duration);
  });
  form.onsubmit=event=>{
    event.preventDefault();
    const response=answer.value.trim();
    if(!response){status.textContent='Escribí una respuesta antes de continuar.';answer.focus();return;}
    const {stimulus_id,video_sha256}=stimuli[responses.length];
    responses.push({stimulus_id,video_sha256,presentation:responses.length+1,response,
      playback_observed:video.played.length>0,playback_complete:playbackComplete});
    if(responses.length<stimuli.length){present();return;}
    releaseVideo();stimuli=[];files.value='';reading.hidden=true;done.hidden=false;status.textContent='';
    $('reading-finished').focus();
  };
  $('reading-save').onclick=()=>{
    const content=JSON.stringify({schema:'lsa-avatar-blind-reading/1',reader_code:readerCode,responses},null,2)+'\n';
    const download=document.createElement('a');
    const uri=URL.createObjectURL(new Blob([content],{type:'application/json'}));
    download.href=uri;download.download='lectura-ciega-lsa.json';download.click();
    setTimeout(()=>URL.revokeObjectURL(uri),5000);
  };
  $('reading-again').onclick=()=>{
    responses=[];status.textContent='';done.hidden=true;setup.hidden=false;files.focus();
  };
  window.addEventListener('pagehide',event=>{if(event.persisted)video.pause();else releaseVideo();});
}

if(typeof document!=='undefined' && document.getElementById('session-select')) setupReader();
