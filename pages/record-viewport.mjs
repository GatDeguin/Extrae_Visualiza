// Pair the finished images by their original frame and media timestamp. An
// edited copy can intentionally remain still while the source continues.
export function sameSample(left,right){
  return left.frameIndex===right.frameIndex && left.timestampUs===right.timestampUs;
}

function drawPanels(ctx, views, mode, character) {
  const {width, height}=ctx.canvas;
  ctx.fillStyle='#172024';
  ctx.fillRect(0,0,width,height);
  const totalAspect=views.reduce((sum,view)=>sum+view.width/view.height,0);
  let x=0;
  for(const view of views) {
    const cell=width*(view.width/view.height)/totalAspect;
    const zoom=Math.min(cell/view.width,height/view.height);
    ctx.drawImage(view,x+(cell-view.width*zoom)/2,(height-view.height*zoom)/2,view.width*zoom,view.height*zoom);
    let label='';
    if (view===character && view.dataset.copy==='true') label='MANUS · copia editada';
    else if (view===character && view.dataset.notice) label='MANUS · '+view.dataset.notice;
    else if (mode==='comparar') label=view===character?'MANUS':'Reconstrucción';
    if(label) {
      ctx.font='600 '+Math.max(12,Math.round(height*.028))+'px system-ui';
      ctx.fillStyle='#162022db';
      ctx.fillRect(x+4,4,Math.min(cell-8,Math.ceil(ctx.measureText(label).width)+14),height*.055+4);
      ctx.fillStyle='#fff';
      ctx.textBaseline='middle';
      ctx.fillText(label,x+11,6+height*.0275,Math.max(1,cell-22));
    }
    x+=cell;
  }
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

export function setupAvatarRecording({getMode,getModel,studio,caption,captionNode,button,status}){
  let detach;
  function canvas(){
    const mode=getMode();
    const source=mode!=='personaje'?getModel()?.recordingCanvas?.():null;
    const character=mode!=='puntos'?studio.recordingCanvas():null;
    if((mode!=='personaje' && !source) || (mode!=='puntos' && !character))throw Error('Esperá a que cargue la vista para grabarla.');
    const views=[source,character].filter(Boolean);
    if(views.some(view=>!view.width || !view.height))throw Error('Esperá al primer cuadro para iniciar la grabación.');
    const out=document.createElement('canvas');
    const ctx=out.getContext('2d',{alpha:false});
    const height=Math.max(...views.map(v=>v.height)), width=views.reduce((sum,v)=>sum+height*v.width/v.height,0);
    const scale=Math.min(1,1920/width,1080/height);
    out.width=2*Math.max(1,Math.round(width*scale/2));out.height=2*Math.max(1,Math.round(height*scale/2));
    let previous='';
    function paint(){
      const copy=character?.dataset.copy==='true';
      if(source && character && !copy && !sameSample(source.dataset,character.dataset))return;
      const cue=caption();
      const text=cue && sameSample(cue,views[0].dataset)?cue.text:'';
      const revision=JSON.stringify([source?.dataset.revision,character?.dataset.revision,text]);
      if(revision===previous)return;
      previous=revision;
      drawPanels(ctx,views,mode,character);
      if(text) drawCaption(ctx,text);
      out.dataset.revision=revision;
      out.dispatchEvent(new Event('avatar-rendered'));
    }
    const captions=new MutationObserver(paint);
    captions.observe(captionNode,{childList:true,characterData:true,subtree:true});
    for(const view of views)view.addEventListener('avatar-rendered',paint);
    detach=()=>{
      captions.disconnect();
      for(const view of views)view.removeEventListener('avatar-rendered',paint);
    };
    paint();
    return out;
  }
  return setupRecorder(canvas,button,status,()=>{
    detach?.();detach=undefined;
    getModel()?.releaseRecordingCanvas?.();studio.releaseRecordingCanvas();
  });
}

export function setupRecorder(getCanvas, button, status, releaseCanvas) {
  let recorder, stream, canvas, track, stopTimer, stopping=false, encoderStarted=false, pieces=[], started, discard=false;
  if(!globalThis.HTMLCanvasElement?.prototype.captureStream || !globalThis.MediaRecorder) {
    button.disabled=true;status.textContent='Este navegador no ofrece grabación del lienzo 3D.';
    return {stop() {}};
  }
  const type=['video/webm;codecs=vp8','video/webm;codecs=vp9','video/mp4','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));
  function requestFrame(){track?.requestFrame?.();}
  function repeatFrame(){
    // The initial comparison was painted before captureStream was attached.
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
      const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='avatar-lsa-'+Date.now()+(mime.includes('mp4')?'.mp4':'.webm');
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
      status.textContent='Video guardado · '+((performance.now()-started)/1000).toFixed(1)+' s.';
    }else if(!discard)status.textContent='No se registraron cuadros. Iniciá la grabación y reproducí la seña antes de detenerla.';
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
      stream=canvas.captureStream(30);
      track=stream.getVideoTracks()[0];
      canvas.addEventListener('avatar-rendered',requestFrame);
      recorder=new MediaRecorder(stream,type?{mimeType:type}:undefined);
      pieces=[];discard=false;encoderStarted=false;started=performance.now();
      recorder.onstart=()=>{encoderStarted=true;if(stopping && recorder.state==='recording')settleStop();};
      recorder.ondataavailable=e=>{if(e.data.size)pieces.push(e.data);};
      recorder.onstop=finish;
      recorder.onerror=()=>{discard=true;status.textContent='El navegador interrumpió la grabación.';};
      recorder.start(200);repeatFrame();button.textContent='Detener y descargar';status.textContent='Grabando el avatar en este dispositivo.';
    }catch(error){
      releaseStream();
      recorder=null;
      status.textContent=error.message;
    }
  };
  return {stop};
}
