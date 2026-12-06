import {validDigest} from './repos-train.mjs';
import {hasAlphanumeric} from './subtitulos.mjs';

export function predictionText(result, source) {
  if (result?.schema==='lsa-h553-diagnostic/1')
    return diagnosticText(result,source,'Diagnóstico H553 importado');
  if (Array.isArray(result)) {
    const hash=source.source_video_sha256 ?? source.source?.sha256;
    const rows=result.filter(row=>row?.schema==='lsa-isolated-v62-receipt/1' && row.task==='isolated_sign'
      && validDigest(hash) && row.source_sha256===hash);
    if (rows.length!==1) throw Error('El recibo V6.2 debe corresponder al video original de esta secuencia.');
    const classification=rows[0].result;
    if (classification?.status==='abstain' && typeof classification.reason==='string')
      return 'Reconocimiento aislado V6.2 · '+classification.reason;
    const hypothesis=classification?.top5?.[0]?.label_es;
    if (classification?.status!=='hipotesis_no_calibrada' || typeof hypothesis!=='string' || !hypothesis)
      throw Error('El recibo de reconocimiento aislado no es válido.');
    return 'Reconocimiento aislado V6.2 · Posible seña: '+hypothesis;
  }
  if (result?.schema!=='lsa-h553-prediction/1' || !validDigest(result.checkpoint_sha256)
      || typeof result.text!=='string' || !['eos','token_limit'].includes(result.stop)
      || !['lsat','studio','lsa64'].includes(result.dataset)
      || result.task!==(result.dataset==='lsa64' ? 'isolated_sign' : 'translation'))
    throw Error('Elegí un resultado JSON del comando predict.');
  const available = [source.tensor_index_sha256, ...(source.archived_tensor_indices ?? [])];
  if (!validDigest(result.tensor_index_sha256) || !available.includes(result.tensor_index_sha256)
      || !validDigest(source.points_sha256) || result.points_sha256!==source.points_sha256
      || result.package_id!==source.package_id || result.frames!==source.frames)
    throw Error('La predicción corresponde a otra secuencia o versión de los tensores.');
  const label=result.task==='isolated_sign' ? 'Etiqueta experimental' : 'Hipótesis experimental en español';
  if (result.task==='translation' && (result.subtitle?.status==='abstained' || !hasAlphanumeric(result.text)))
    return label+' · El modelo se abstuvo de generar un subtítulo.';
  return label+' · '+(result.text || 'El modelo no generó texto.')+
    (result.stop==='token_limit' ? ' (Se alcanzó el límite de tokens.)' : '');
}

export function diagnosticText(result, source, label='Diagnóstico H553') {
  const pin=source?.h553_diagnostic;
  if (result?.schema!=='lsa-h553-diagnostic/1' || result.subtitle_status!=='withheld_unvalidated'
      || !['pin_sha256','checkpoint_sha256','spaces_sha256'].every(key=>validDigest(result[key]) && (!pin || result[key]===pin[key]))
      || !validDigest(result.points_sha256) || result.points_sha256!==source?.points_sha256
      || !validDigest(result.tensor_index_sha256) || result.tensor_index_sha256!==source?.tensor_index_sha256
      || result.package_id!==(source?.package_id ?? source?.id) || result.frames!==source?.frames
      || typeof result.text!=='string' || !['eos','token_limit'].includes(result.stop))
    throw Error('El diagnóstico difiere de la secuencia o del modelo fijado.');
  if (result.status==='abstained' && !result.text)
    return `${label} · El modelo se abstuvo.`;
  if (result.status==='candidate_text' && result.stop==='eos' && hasAlphanumeric(result.text))
    return `${label} · Salida experimental: ${result.text}`;
  throw Error('La salida H553 no corresponde al contrato de diagnóstico.');
}

export function h553DiagnosticPanel(form) {
  const input=form.querySelector('input'), status=form.querySelector('[role=status]');
  const submit=form.querySelector('button[type=submit]'), download=form.querySelector('[data-h553-export]');
  let source, pending, receipt;
  download.onclick=()=>{
    if (!receipt) return;
    const link=document.createElement('a');
    const url=URL.createObjectURL(new Blob([JSON.stringify(receipt)],{type:'application/json'}));
    link.href=url;
    link.download=source.id+'-diagnostico-h553.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),10000);
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if (pending || !source?.h553_diagnostic) return;
    const token=input.value.trim(), current=source;
    input.value='';
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
      status.textContent='Ingresá el token de inferencia del Estudio.';
      input.focus();
      return;
    }
    const controller=new AbortController();
    pending=controller;
    receipt=null;
    download.hidden=true;
    submit.disabled=true;
    status.textContent='Ejecutando el modelo experimental sobre la secuencia completa…';
    try {
      const response=await fetch('/api/h553-diagnostic',{
        method:'POST',credentials:'same-origin',redirect:'error',signal:controller.signal,
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({package_id:current.id,points_sha256:current.points_sha256,
          tensor_index_sha256:current.tensor_index_sha256}),
      });
      const data=await response.json();
      if (!response.ok) throw Error(data.error?.message || 'No se pudo ejecutar el diagnóstico H553.');
      if (pending!==controller) return;
      status.textContent=diagnosticText(data,current);
      receipt=data;
      download.hidden=false;
    } catch (error) {
      if (pending===controller) status.textContent=error.message;
    } finally {
      if (pending===controller) {
        pending=null;
        submit.disabled=false;
      }
    }
  };
  return next=>{
    pending?.abort();
    pending=null;
    receipt=null;
    source=next;
    input.value='';
    status.textContent='';
    submit.disabled=false;
    download.hidden=true;
    form.hidden=!next?.h553_diagnostic;
  };
}

export function predictionPanel(panel) {
  const input=panel.querySelector('input'), output=panel.querySelector('[role=status]');
  let source, version=0;
  input.onchange=async()=>{
    const file=input.files[0], current=++version;
    input.value='';
    if (!file || !source) return;
    try {
      const result=JSON.parse(await file.text());
      if (current===version) output.textContent=predictionText(result,source);
    } catch (error) {if(current===version) output.textContent=error.message;}
  };
  return next=>{
    version++; source=next; input.value=''; output.textContent='';
    panel.open=false; panel.hidden=!(next?.tensor_index_sha256 || next?.source_video_sha256 || next?.source?.sha256);
  };
}

export function isolatedPredictionText(job, source) {
  if (job?.schema !== 'lsa-studio-isolated-job/1' || job.state !== 'complete' || job.task !== 'isolated_sign'
      || job.model !== 'v62' || job.package_id !== source?.id || !validDigest(source?.points_sha256)
      || job.points_sha256 !== source.points_sha256 || source?.isolated_sign?.model !== 'v62'
      || !validDigest(source.isolated_sign.source_sha256)) {
    throw Error('El trabajo V6.2 no corresponde al paquete abierto.');
  }
  return predictionText([job.receipt], {source_video_sha256: source.isolated_sign.source_sha256});
}

export function isolatedSignPanel(form) {
  const input=form.querySelector('input'), status=form.querySelector('[role=status]');
  const submit=form.querySelector('button[type=submit]'), download=form.querySelector('[data-v62-export]');
  let source, pending, retryId, receipt;
  download.onclick=()=>{
    if (!receipt) return;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify([receipt])],{type:'application/json'}));
    link.download=source.id+'-v62.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),10000);
  };
  async function request(path, options) {
    const response = await fetch('/api/inference/jobs'+path, {...options, credentials:'same-origin', redirect:'error'});
    const data = await response.json();
    if (!response.ok) {
      const message = data.error?.message ?? data.error;
      throw Error(typeof message === 'string' ? message : 'El Estudio no pudo ejecutar V6.2.');
    }
    return data;
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    if (pending || !source?.isolated_sign) return;
    const current = source;
    const token = input.value.trim();
    input.value = '';
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
      status.textContent='Ingresá el token de inferencia del Estudio.';
      input.focus();
      return;
    }
    const controller = new AbortController();
    pending=controller;
    submit.disabled=true;
    download.hidden=true;
    receipt=null;
    status.textContent='Verificando el paquete y ejecutando V6.2…';
    const headers={Authorization:'Bearer '+token};
    retryId ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), value=>value.toString(16).padStart(2,'0')).join('');
    const id=retryId;
    try {
      let job=await request('', {method:'POST', signal:controller.signal,
        headers:{...headers,'Content-Type':'application/json','Idempotency-Key':id},
        body:JSON.stringify({package_id:current.id})});
      const deadline=performance.now()+260000;
      while (job.id === id && job.state === 'running' && performance.now() < deadline) {
        await new Promise(resolve=>setTimeout(resolve,500));
        job=await request('/'+id,{headers,signal:controller.signal});
      }
      if (pending !== controller) return;
      if (job.id !== id || !['complete','failed'].includes(job.state)) throw Error('El trabajo sigue pendiente. Volvé a consultar.');
      retryId=null;
      if (job.state === 'failed') throw Error(job.error?.message || 'V6.2 no pudo completar el reconocimiento.');
      status.textContent=isolatedPredictionText(job,current);
      receipt=job.receipt;
      download.hidden=false;
    } catch (error) {
      if (pending === controller) status.textContent=error.message;
    } finally {
      if (pending === controller) {
        pending=null;
        submit.disabled=false;
      }
    }
  };
  return next=>{
    pending?.abort();
    pending=null;
    retryId=null;
    receipt=null;
    source=next;
    input.value='';
    status.textContent='';
    submit.disabled=false;
    download.hidden=true;
    form.hidden=next?.isolated_sign?.model!=='v62' || !validDigest(next.isolated_sign.source_sha256);
  };
}
