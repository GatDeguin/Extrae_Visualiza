import {MAX_BROWSER_IMPORT_BYTES} from './browser-capture.mjs';
import {readBrowserBatch} from './browser-batch-archive.mjs';
import {matchBrowserBatchOriginals} from './browser-batch.mjs';

const phases={verify:'Verificando el original',runtime:'Cargando el motor tensorial',points:'Validando los puntos',
  tensors:'Derivando los tensores',archive:'Empaquetando el resultado'};
const coverageLabels={pose:'Cuerpo',face:'Rostro',hand_left:'Mano izquierda',hand_right:'Mano derecha'};
const faceLabels={browInnerUp:'Elevación interna de cejas',eyeBlinkLeft:'Parpadeo izquierdo',
  eyeBlinkRight:'Parpadeo derecho',jawOpen:'Apertura de mandíbula'};
const fraction=new Intl.NumberFormat('es-AR',{style:'percent',maximumFractionDigits:1});
const integer=new Intl.NumberFormat('es-AR');

function tensorBundleRows(summary) {
  const {coverage,frames,clock_sources:clocks}=summary;
  const clockRows=[];
  if (summary.native_clock_verified) clockRows.push(['PTS originales verificados',`${clocks.pts} de ${frames}`]);
  if (clocks.browser_media_time) clockRows.push(['Cuadros con reloj de presentación',`${clocks.browser_media_time} de ${frames}`]);
  if (clocks.browser_current_time) clockRows.push(['Cuadros con tiempo estimado',`${clocks.browser_current_time} de ${frames}`]);
  const expressions=coverage.face_expression;
  const faceRows=expressions ? [
    ['Expresiones faciales · coeficientes disponibles',
      `${integer.format(expressions.coefficient_samples)} de ${integer.format(frames*expressions.coefficient_count)}`],
    ['Expresiones faciales · intervalos de coeficiente con soporte',
      `${integer.format(expressions.coefficient_intervals)} de ${integer.format((frames-1)*expressions.coefficient_count)}`],
    ...Object.entries(faceLabels).flatMap(([key,label])=>{
      const support=expressions.selected?.[key];
      return support ? [[label,`${support.samples} de ${frames} cuadros · ${support.intervals} de ${frames-1} intervalos`]] : [];
    }),
  ] : [];
  return [
    ...clockRows,
    ['Intervalos con continuidad temporal',`${coverage.continuous_intervals} de ${frames-1}`],
    ...Object.entries(coverageLabels).map(([key,label])=>[
      `Disponibilidad XY · ${label}`,fraction.format(coverage.regions[key].xy_fraction),
    ]),
    ...faceRows,
    ['SHA-256 de puntos',summary.points_sha256],
    ['SHA-256 de espacios',summary.spaces_sha256],
    ['SHA-256 del índice tensorial',summary.tensor_index_sha256],
  ];
}

function tensorBundleDetails(summary) {
  const details=document.createElement('details');
  const heading=document.createElement('summary');
  heading.textContent='Reloj, cobertura y huellas';
  const list=document.createElement('dl');
  for (const [label,value] of tensorBundleRows(summary)) {
    const dt=document.createElement('dt');
    const dd=document.createElement('dd');
    dt.textContent=label;
    dd.textContent=value;
    list.append(dt,dd);
  }
  details.append(heading,list);
  if (summary.identity_status==='captura_navegador_sin_pista_acreditada') {
    const next=document.createElement('p');
    next.textContent='Para usarlo en entrenamiento, acreditá la pista de la persona señante y asociá la referencia a la secuencia completa.';
    details.append(next);
  }
  return details;
}

async function fromSelection(file,originals,signal) {
  if (!file) throw Error('Elegí una captura H553 o un lote de capturas.');
  if (/\.zip$/iu.test(file.name)) {
    const entries=await readBrowserBatch(file,{signal});
    const pairs=await matchBrowserBatchOriginals(entries,originals,undefined,{signal});
    signal.throwIfAborted();
    return pairs.map(({entry,original})=>({...entry,original}));
  }
  if (originals.length>1 || (originals[0] && !/\.(mp4|mov)$/iu.test(originals[0].name)))
    throw Error('Para una captura individual, elegí un solo original MP4 o MOV si corresponde.');
  return [{name:file.name,blob:file,original:originals[0]}];
}

async function convertOne(getWorker,entry,signal,onProgress) {
  if (entry.blob.size<1 || entry.blob.size>MAX_BROWSER_IMPORT_BYTES)
    throw Error('La captura H553 debe pesar entre 1 byte y 128 MiB.');
  const capture=await entry.blob.arrayBuffer();
  signal.throwIfAborted();
  const worker=getWorker();
  return new Promise((resolve,reject)=>{
    const abort=()=>settle(reject,signal.reason);
    const error=()=>settle(reject,Error('Se interrumpió el motor tensorial del navegador.'));
    const message=({data})=>{
      if (data.type==='progress') onProgress(data);
      else if (data.type==='complete') settle(resolve,data);
      else settle(reject,Error(data.message));
    };
    function settle(callback,value) {
      signal.removeEventListener('abort',abort);
      worker.removeEventListener('message',message);
      worker.removeEventListener('error',error);
      callback(value);
    }
    signal.addEventListener('abort',abort,{once:true});
    worker.addEventListener('message',message);
    worker.addEventListener('error',error);
    try {worker.postMessage({capture,original:entry.original,sourceSha256:entry.sourceSha256},[capture]);}
    catch (failure) {settle(reject,failure);}
  });
}

export function setupBrowserTensorExport(panel) {
  const get=suffix=>panel.querySelector('#browser-tensor-'+suffix);
  const [form,input,originals,start,stop,status,results]=['form','input','originals','start','stop','status','results'].map(get);
  const downloads=new Set();
  let active;
  function clearDownloads() {
    for (const url of downloads) URL.revokeObjectURL(url);
    downloads.clear();
    results.replaceChildren();
  }
  function setBusy(busy) {
    [input,originals].forEach(control=>{control.disabled=busy;});
    start.disabled=busy || !input.files.length;
    stop.hidden=!busy;
  }
  async function run(prepare) {
    if (active) {status.scrollIntoView({block:'nearest'});return;}
    panel.open=true;
    if (typeof Worker!=='function' || typeof WebAssembly!=='object') {
      status.textContent='Este navegador necesita Web Workers y WebAssembly para generar los tensores.';
      return;
    }
    active=new AbortController();
    const {signal}=active;
    setBusy(true);
    status.textContent='Leyendo las capturas H553…';
    let worker, fatal, completed=0, failed=0;
    try {
      const entries=await prepare(signal);
      signal.throwIfAborted();
      clearDownloads();
      worker=new Worker(new URL('./browser-tensor-worker.mjs',import.meta.url),{type:'module'});
      worker.addEventListener('error',event=>{
        event.preventDefault();
        fatal=Error('Se interrumpió el motor tensorial. Volvé a iniciar la conversión.');
      },{once:true});
      const getWorker=()=>{
        if (fatal) throw fatal;
        return worker;
      };
      for (const [index,entry] of entries.entries()) {
        signal.throwIfAborted();
        const row=document.createElement('li');
        results.append(row);
        row.textContent=entry.name ? `${entry.name} · Preparando` : 'Preparando';
        const fileNumber=`Archivo ${index+1} de ${entries.length}`;
        status.textContent=fileNumber;
        try {
          const {summary,zip}=await convertOne(getWorker,entry,signal,({stage,count,total})=>{
            const label=phases[stage] ?? 'Procesando';
            const current=`${fileNumber} · ${label}`;
            if (status.textContent!==current) status.textContent=current;
            row.textContent=[entry.name,label,count>0 ? `${count}${total ? ` / ${total}` : ''} cuadros` : ''].filter(Boolean).join(' · ');
          });
          const link=document.createElement('a');
          const url=URL.createObjectURL(new Blob([zip],{type:'application/zip'}));
          downloads.add(url);
          link.href=url;
          link.download=summary.file_name;
          link.textContent='Descargar paquete tensorial';
          row.replaceChildren(`${summary.name} · ${summary.frames} cuadros · ${summary.space_version}`,
            document.createElement('br'),link,tensorBundleDetails(summary));
          completed++;
        } catch (error) {
          row.textContent=[entry.name,signal.aborted?'Cancelado':error.message].filter(Boolean).join(' · ');
          signal.throwIfAborted();
          if (fatal) throw fatal;
          failed++;
        }
      }
      status.textContent=`${completed} de ${entries.length} paquetes listos${failed ? ` · ${failed} con error` : ''}.`;
    } catch (error) {
      status.textContent=signal.aborted ? `Conversión cancelada · ${completed} paquetes listos.` : error.message;
    } finally {
      worker?.terminate();
      active=undefined;
      setBusy(false);
    }
  }
  form.onsubmit=event=>{
    event.preventDefault();
    const capture=input.files[0], sources=[...originals.files];
    void run(signal=>fromSelection(capture,sources,signal));
  };
  input.addEventListener('change',()=>{start.disabled=Boolean(active) || !input.files.length;});
  stop.onclick=()=>active?.abort();
  window.addEventListener('pagehide',event=>{
    active?.abort();
    if (!event.persisted) clearDownloads();
  });
  setBusy(false);
  return entries=>{
    if (!active) {
      input.value='';
      originals.value='';
    }
    void run(async()=>entries);
    panel.scrollIntoView({block:'nearest'});
  };
}
