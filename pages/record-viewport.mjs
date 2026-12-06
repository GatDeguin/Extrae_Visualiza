import {localDigest} from './local-digest.mjs';

// Match subtitles with the source frame displayed by the avatar.
export function sameSample(left,right){
  return left.frameIndex===right.frameIndex && left.timestampUs===(right.sourceTimestampUs || right.timestampUs);
}

function drawCaption(ctx,text) {
  const {width,height}=ctx.canvas;
  const font=Math.max(14,Math.round(height*.041)), lineHeight=font*1.25;
  ctx.font='500 '+font+'px system-ui';
  const lines=[];
  for(const paragraph of text.split('\n')) {
    let line='';
    for(const word of paragraph.split(/\s+/)) {
      const next=line?line+' '+word:word;
      if(line && ctx.measureText(next).width>width*.94) {
        lines.push(line);
        line=word;
      } else line=next;
    }
    if(line) lines.push(line);
  }
  const top=height-(lines.length+.4)*lineHeight;
  ctx.fillStyle='#121a1fe8';
  ctx.fillRect(0,top,width,height-top);
  ctx.fillStyle='#fff';
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  lines.forEach((line,i)=>ctx.fillText(line,width/2,top+(.7+i)*lineHeight,width*.96));
  ctx.textAlign='left';
}

function downloadBlob(blob,filename) {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(blob);link.download=filename;link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),5000);
}

function observeFrame(clock,data) {
  const number=value=>/^\d+$/.test(value ?? '') && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  const frame_index=number(data.frameIndex);
  const timestamp_us=number(data.sourceTimestampUs) ?? number(data.timestampUs);
  if (frame_index===null || timestamp_us===null) return;
  const sample={frame_index,timestamp_us};
  if (clock.last?.frame_index===frame_index && clock.last.timestamp_us===timestamp_us) return;
  if (clock.last && (frame_index<clock.last.frame_index || timestamp_us<clock.last.timestamp_us)) clock.backward_steps++;
  clock.first ??= sample;
  clock.last=sample;
  clock.rendered_source_samples++;
}

export function setupAvatarRecording({getModel,caption,captionNode,button,status,mode,receiptButton,getProvenance}){
  let detach, take, receipt, savingReceipt=false;
  function receiptState(active=false) {
    if (!receiptButton) return;
    receiptButton.hidden=!receipt;
    receiptButton.disabled=active || savingReceipt || !receipt;
  }
  if (receiptButton) receiptButton.onclick=async()=>{
    if (!receipt || savingReceipt) return;
    const saved=receipt;
    savingReceipt=true;receiptState();
    try {
      const bytes=await saved.blob.arrayBuffer();
      const sha256=globalThis.crypto.subtle
        ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('')
        : localDigest(bytes,'SHA-256');
      const json=new Blob([JSON.stringify({...saved.data,video_sha256:sha256},null,2)+'\n'],{type:'application/json'});
      downloadBlob(json,saved.data.stimulus_id+'-clave-de-coordinacion.json');
    }catch(error){status.textContent='No se pudo comprobar la huella del estímulo. '+error.message;}
    finally{savingReceipt=false;receiptState(Boolean(mode?.disabled));}
  };
  function canvas(){
    const source = getModel()?.recordingCanvas?.();
    if (!source?.width || !source.height) throw Error('Esperá al primer cuadro del avatar para grabarlo.');
    const blind=mode?.value==='blind';
    const clock={first:null,last:null,rendered_source_samples:0,backward_steps:0};
    if (blind) {
      const stimulus_id=Array.from(crypto.getRandomValues(new Uint8Array(12)),byte=>byte.toString(16).padStart(2,'0')).join('');
      take={schema:'lsa-avatar-stimulus-key/1',stimulus_id,source:getProvenance?.() ?? null,
        source_clock:clock,embedded_subtitles:false,audio:false};
    } else take=null;
    const out = document.createElement('canvas');
    const ctx = out.getContext('2d',{alpha:false});
    const scale = Math.min(1,1920/source.width,1080/source.height);
    out.width = 2*Math.max(1,Math.round(source.width*scale/2));
    out.height = 2*Math.max(1,Math.round(source.height*scale/2));
    let previous = '';
    function paint(){
      const cue = blind ? null : caption();
      const text = cue && sameSample(cue,source.dataset) ? cue.text : '';
      const revision = JSON.stringify([source.dataset.revision,text]);
      if (revision===previous) return;
      previous = revision;
      ctx.fillStyle = '#172024';
      ctx.fillRect(0,0,out.width,out.height);
      const zoom = Math.min(out.width/source.width,out.height/source.height);
      const w = source.width*zoom, h = source.height*zoom;
      ctx.drawImage(source,(out.width-w)/2,(out.height-h)/2,w,h);
      if (text) drawCaption(ctx,text);
      if (blind) observeFrame(clock,source.dataset);
      out.dataset.revision = revision;
      out.dispatchEvent(new Event('avatar-rendered'));
    }
    let scheduled=false, closed=false;
    function schedulePaint(){
      if(scheduled||closed)return;
      scheduled=true;
      queueMicrotask(()=>{
        scheduled=false;
        if(!closed)paint();
      });
    }
    const captions = blind ? null : new MutationObserver(schedulePaint);
    captions?.observe(captionNode,{childList:true,characterData:true,subtree:true});
    source.addEventListener('avatar-rendered',schedulePaint);
    detach = ()=>{
      closed=true;
      captions?.disconnect();
      source.removeEventListener('avatar-rendered',schedulePaint);
    };
    paint();
    return out;
  }
  return setupRecorder(canvas,button,status,()=>{
    detach?.();detach=undefined;
    getModel()?.releaseRecordingCanvas?.();
  },{
    onRecording(active){
      if (mode) mode.disabled=active;
      receiptState(active);
    },
    deliver(blob,ext,durationMs){
      if (!take) {
        downloadBlob(blob,'avatar-lsa-'+Date.now()+ext);
        return;
      }
      const filename='estimulo-'+take.stimulus_id+ext;
      receipt={blob,data:{...take,video_filename:filename,video_bytes:blob.size,duration_ms:durationMs}};
      downloadBlob(blob,filename);
    },
  });
}

export function setupRecorder(getCanvas, button, status, releaseCanvas, {onRecording=()=>{},deliver}={}) {
  let recorder, stream, canvas, track, stopTimer, stopping=false, encoderStarted=false, pieces=[], started, discard=false;
  if(!globalThis.HTMLCanvasElement?.prototype.captureStream || !globalThis.MediaRecorder) {
    button.disabled=true;status.textContent='Este navegador no ofrece grabación del lienzo 3D.';
    return {stop() {}};
  }
  const type=['video/webm;codecs=vp8','video/webm;codecs=vp9','video/mp4','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));
  function requestFrame(){track?.requestFrame?.();}
  function repeatFrame(){
    // The initial view was painted before captureStream was attached.
    // Signal a fresh paint even when a paused sign is the only sample available.
    if(canvas.dataset.revision)canvas.getContext('2d')?.drawImage(canvas,0,0);
    requestFrame();
  }
  function releaseStream(){
    canvas?.removeEventListener('avatar-rendered',requestFrame);canvas=null;track=null;
    stream?.getTracks().forEach(t=>t.stop());stream=null;
    releaseCanvas();
  }
  function finish(){
    clearTimeout(stopTimer);stopping=false;
    releaseStream();
    const mime=recorder.mimeType || type || 'video/webm';
    const blob=new Blob(pieces,{type:mime});pieces=[];recorder=null;
    button.textContent='Grabar avatar';button.disabled=false;
    if(!discard && blob.size){
      const durationMs=Math.round(performance.now()-started);
      const ext=mime.includes('mp4')?'.mp4':'.webm';
      if (deliver) deliver(blob,ext,durationMs);
      else downloadBlob(blob,'avatar-lsa-'+Date.now()+ext);
      status.textContent='Video guardado · '+(durationMs/1000).toFixed(1)+' s.';
    }else if(!discard)status.textContent='No se registraron cuadros. Iniciá la grabación y reproducí la seña antes de detenerla.';
    onRecording(false);
  }
  function stop(cancel=false){
    if(!recorder || recorder.state==='inactive')return;
    if(!stopping)releaseCanvas();
    discard=cancel;button.disabled=true;
    if(cancel){clearTimeout(stopTimer);recorder.stop();return;}
    if(stopping)return;
    // A quick stop can precede the first encoded picture. Keep the selected
    // terminal sample fixed while the encoder joins the canvas stream.
    stopping=true;
    repeatFrame();
    settleStop();
  }
  function settleStop(){
    clearTimeout(stopTimer);
    if(encoderStarted)repeatFrame();
    stopTimer=setTimeout(()=>{if(recorder?.state==='recording')recorder.stop();},encoderStarted?150:4000);
  }
  button.onclick=()=>{
    if(recorder){stop();return;}
    try {
      canvas=getCanvas();
      if(!canvas)throw Error('La vista seleccionada todavía no tiene un lienzo disponible para grabar.');
      stream=canvas.captureStream(60);
      track=stream.getVideoTracks()[0];
      canvas.addEventListener('avatar-rendered',requestFrame);
      recorder=new MediaRecorder(stream,type?{mimeType:type}:undefined);
      pieces=[];discard=false;encoderStarted=false;started=performance.now();
      recorder.onstart=()=>{encoderStarted=true;if(stopping && recorder.state==='recording')settleStop();};
      recorder.ondataavailable=e=>{if(e.data.size)pieces.push(e.data);};
      recorder.onstop=finish;
      recorder.onerror=()=>{discard=true;status.textContent='El navegador interrumpió la grabación.';};
      recorder.start(200);repeatFrame();button.textContent='Detener y descargar';status.textContent='Grabando el avatar en este dispositivo.';
      onRecording(true);
    }catch(error){
      releaseStream();
      recorder=null;
      status.textContent=error.message;
      onRecording(false);
    }
  };
  return {stop};
}
