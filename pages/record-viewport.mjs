export function setupRecorder(getCanvas, button, status, releaseCanvas) {
  let recorder, stream, pieces=[], started, discard=false;
  if(!globalThis.HTMLCanvasElement?.prototype.captureStream || !globalThis.MediaRecorder) {
    button.disabled=true;status.textContent='Este navegador no ofrece grabación del lienzo 3D.';
    return {stop() {}};
  }
  const type=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/mp4','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));
  function finish(){
    stream?.getTracks().forEach(t=>t.stop());stream=null;
    releaseCanvas();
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
    discard=cancel;button.disabled=true;recorder.stop();
  }
  button.onclick=()=>{
    if(recorder){stop();return;}
    try {
      const canvas=getCanvas();
      if(!canvas)throw Error('La vista seleccionada todavía no tiene un lienzo disponible para grabar.');
      stream=canvas.captureStream(30);
      recorder=new MediaRecorder(stream,type?{mimeType:type}:undefined);
      pieces=[];discard=false;started=performance.now();
      recorder.ondataavailable=e=>{if(e.data.size)pieces.push(e.data);};
      recorder.onstop=finish;
      recorder.onerror=()=>{discard=true;status.textContent='El navegador interrumpió la grabación.';};
      recorder.start(1000);button.textContent='Detener y descargar';status.textContent='Grabando el avatar en este dispositivo.';
    }catch(error){stream?.getTracks().forEach(t=>t.stop());stream=null;recorder=null;releaseCanvas();status.textContent=error.message;}
  };
  return {stop};
}
