import {MAX_BATCH_BYTES,MAX_BATCH_FILES,writeBrowserBatch} from './browser-batch-archive.mjs';
import {browserCaptureName,MAX_BROWSER_ORIGINAL_BYTES} from './browser-capture.mjs';
import {sha256} from './tensor-archive.mjs';

const videoFile = file => /\.(?:mp4|mov)$/iu.test(file.name) && file.size>0 && file.size<=MAX_BROWSER_ORIGINAL_BYTES;
const nameOf = file => browserCaptureName(file.name);

export async function matchBrowserBatchOriginals(captures, originals, onProgress=()=>{}, {signal}={}) {
  if (originals.length!==captures.length || originals.some(file=>!videoFile(file))) {
    throw Error(`Elegí los ${captures.length} originales MP4 o MOV de este lote. Cada archivo admite hasta 96 MiB.`);
  }
  const expected=new Set(captures.map(entry=>entry.sourceSha256));
  const index=new Map();
  for (const [position,file] of originals.entries()) {
    signal?.throwIfAborted();
    onProgress(position,originals.length);
    const hash=await sha256(await file.arrayBuffer());
    signal?.throwIfAborted();
    if (!expected.has(hash) || index.has(hash)) throw Error(`El archivo «${nameOf(file)}» no coincide con un original pendiente del lote.`);
    index.set(hash,file);
  }
  return captures.map(entry=>({entry,original:index.get(entry.sourceSha256)}));
}

export async function stageBrowserBatch(pairs, upload, onProgress) {
  const items=[];
  for (const [index,{entry,original}] of pairs.entries()) {
    onProgress(index,pairs.length);
    const capture=await upload(entry.blob,'browser_capture',`capture-${index+1}.json`);
    const video_path=await upload(original,'video',original.name);
    items.push({capture,video_path});
  }
  return {mode:'import_browser_batch',items};
}

export async function submitBrowserBatchToStudio(captures,onProgress,{signal}={}) {
  const post=async (route,body,contentType)=>{
    const response=await fetch(route,{method:'POST',headers:{'Content-Type':contentType},body,signal});
    const result=await response.json();
    if (!response.ok) throw Error(result.error || 'El Estudio no pudo aceptar el lote.');
    return result;
  };
  const pairs=captures.map(entry=>({entry,original:entry.original}));
  const payload=await stageBrowserBatch(pairs,async (body,kind,name)=>{
    signal?.throwIfAborted();
    const query=new URLSearchParams({kind,name});
    return (await post(`/api/input?${query}`,body,'application/octet-stream')).path;
  },onProgress);
  return post('/api/start',JSON.stringify(payload),'application/json');
}

function button(label, action) {
  const node=document.createElement('button');
  node.type='button';
  node.textContent=label;
  node.onclick=action;
  return node;
}

function downloadPart(entry) {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(entry.blob);
  link.download=entry.name.replace(/\.(?:mp4|mov)$/iu,'')+'-h553.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
}

export function setupBrowserBatch(root,{createDetector,onStart,onEnd,onOpen,onTensors,onImport}) {
  const get=field=>root.querySelector('#browser-batch-'+field);
  const files=get('files'),start=get('start'),stop=get('stop'),download=get('download');
  const status=get('status'),progress=get('progress'),results=get('results');
  const tensors=get('tensors'),send=get('send');
  let active, archiveUrl, transfer;
  function sync() {
    start.disabled=Boolean(active || transfer) || !files.files.length;
    files.disabled=Boolean(active || transfer);
    send.disabled=Boolean(active || transfer);
    stop.hidden=!active;
    stop.disabled=Boolean(active?.signal.aborted);
  }
  function clearArchive() {
    if (archiveUrl) URL.revokeObjectURL(archiveUrl);
    archiveUrl=undefined;
    download.removeAttribute('href');
    download.hidden=true;
  }
  files.addEventListener('change',sync);
  stop.onclick=()=>{active?.abort();sync();};
  start.onclick=async()=>{
    if (active || transfer) return;
    const selection=[...files.files];
    if (!selection.length || selection.length>MAX_BATCH_FILES) {
      status.textContent=`Elegí entre 1 y ${MAX_BATCH_FILES} videos.`;
      return;
    }
    if (typeof VideoDecoder!=='function' || typeof EncodedVideoChunk!=='function') {
      status.textContent='El lote requiere WebCodecs. Podés extraer un lote en el Estudio de escritorio.';
      return;
    }
    const controller=new AbortController();
    try {onStart(controller);}
    catch (error) {status.textContent=error.message;return;}
    const {signal}=controller;
    active=controller;
    sync();
    clearArchive();
    tensors.hidden=true;
    tensors.onclick=null;
    send.hidden=true;
    send.onclick=null;
    const rows=selection.map(file=>{
      const row=document.createElement('li'),detail=document.createElement('span');
      detail.textContent='Pendiente';
      row.append(nameOf(file)+' · ',detail);
      return {row,detail};
    });
    results.replaceChildren(...rows.map(item=>item.row));
    results.hidden=false;
    progress.hidden=false;
    progress.max=selection.length;
    progress.value=0;
    const successes=[], seen=new Set();
    let bytes=0, failures=0;
    try {
      const {extractOfflineH553}=await import('./offline-video.mjs');
      for (const [index,file] of selection.entries()) {
        if (signal.aborted) break;
        const {row,detail}=rows[index];
        status.textContent=`Procesando video ${index+1} de ${selection.length}.`;
        detail.textContent='Leyendo el índice';
        try {
          if (!videoFile(file)) throw Error('Usá MP4 o MOV de hasta 96 MiB.');
          const entry=await extractOfflineH553(file,{signal,createDetector,onProgress:(count,total)=>{
            progress.value=index+count/total;
            detail.textContent=`${count} de ${total} cuadros`;
          }});
          signal.throwIfAborted();
          if (seen.has(entry.sourceSha256)) throw Error('Este original ya está en el lote.');
          if (bytes+entry.blob.size>MAX_BATCH_BYTES-16384) throw Error('El ZIP del lote alcanzó 128 MiB. Procesá este archivo en otro lote.');
          bytes+=entry.blob.size;
          seen.add(entry.sourceSha256);
          successes.push({...entry,original:file});
          detail.textContent=`${entry.frameCount} cuadros con PTS`;
          const actions=document.createElement('div');
          actions.className='source-actions';
          actions.append(button('Ver en el avatar',async()=>{
            if (active) return;
            try {await onOpen(entry);}
            catch (error) {status.textContent=error.message;}
          }),button('Descargar JSON',()=>downloadPart(entry)));
          row.append(actions);
        } catch (error) {
          if (signal.aborted) {detail.textContent='Cancelado';break;}
          failures++;
          detail.textContent=error.message;
        }
        progress.value=index+1;
      }
      stop.disabled=true;
      if (successes.length) {
        status.textContent='Preparando el ZIP H553…';
        const archive=await writeBrowserBatch(successes);
        archiveUrl=URL.createObjectURL(archive);
        download.href=archiveUrl;
        download.hidden=false;
      }
      const summary=[`${successes.length} de ${selection.length} videos listos`];
      if (failures) summary.push(`${failures} con error`);
      if (signal.aborted) summary.push('lote cancelado');
      status.textContent=summary.join(' · ')+'.';
    } catch (error) {
      status.textContent=error.message;
    } finally {
      if (successes.length) {
        tensors.onclick=()=>onTensors(successes);
        tensors.hidden=false;
        if (onImport) {
          send.hidden=false;
          send.onclick=async()=>{
            if (active || transfer) return;
            transfer=new AbortController();
            sync();
            try {
              await onImport(successes,(index,total)=>{
                status.textContent=`Preparando archivo ${index+1} de ${total} para el Estudio…`;
              },{signal:transfer.signal});
            } catch (error) {
              if (!transfer.signal.aborted) status.textContent=error.message;
            } finally {
              transfer=undefined;
              sync();
            }
          };
        }
      }
      active=undefined;
      onEnd(controller);
      sync();
    }
  };
  window.addEventListener('pagehide',event=>{
    active?.abort();
    transfer?.abort();
    if (!event.persisted) clearArchive();
  });
  sync();
}
