import {prepareStimuli, readerCodePattern} from './lectura-ciega.mjs';

const keySchema='lsa-avatar-stimulus-key/1';
const readingSchema='lsa-avatar-blind-reading/1';
const idPattern=/^[a-f0-9]{24}$/;
const shaPattern=/^[a-f0-9]{64}$/;
const matches=(value, pattern)=>typeof value==='string' && pattern.test(value);
const nonNegative=value=>Number.isSafeInteger(value) && value>=0;

function keyFields(key) {
  if (key?.schema!==keySchema || !matches(key.stimulus_id,idPattern) || !matches(key.video_sha256,shaPattern)
      || !nonNegative(key.video_bytes) || key.video_bytes===0 || key.embedded_subtitles!==false || key.audio!==false)
    throw Error('La clave debe identificar un estímulo ciego con huella, sin audio ni subtítulos.');
  const fields=['kind','package_id','clip_id','dataset','split','local_role','catalog_commit',
    'points_sha256','source_video_sha256','tensor_index_sha256','reference_text'];
  const source=Object.fromEntries(fields.map(field=>[field,key.source?.[field] ?? null]));
  for (const value of Object.values(source)) if (value!==null && typeof value!=='string')
    throw Error('La procedencia de la clave contiene un campo inválido.');
  const clock=key.source_clock;
  if (!nonNegative(clock?.rendered_source_samples) || !nonNegative(clock?.backward_steps)
      || ![clock.first,clock.last].every(frame=>frame===null ||
        (nonNegative(frame?.frame_index) && nonNegative(frame?.timestamp_us)))) throw Error('Reloj del estímulo inválido.');
  const stamp=frame=>frame===null ? null : {frame_index:frame.frame_index,timestamp_us:frame.timestamp_us};
  return {stimulus_id:key.stimulus_id,video_sha256:key.video_sha256,video_bytes:key.video_bytes,source,
    source_clock:{first:stamp(clock.first),last:stamp(clock.last),
      rendered_source_samples:clock.rendered_source_samples,backward_steps:clock.backward_steps}};
}

function readingRows(reading) {
  const code=reading?.reader_code ?? null;
  if (reading?.schema!==readingSchema || !Array.isArray(reading.responses)
      || reading.responses.length===0 || reading.responses.length>20
      || (code!==null && !matches(code,readerCodePattern))) throw Error('El archivo de respuestas tiene un formato inválido.');
  const seen=new Set();
  return reading.responses.map((row,index)=>{
    if (!matches(row?.stimulus_id,idPattern) || seen.has(row.stimulus_id) || !matches(row.video_sha256,shaPattern)
        || row.presentation!==index+1 || typeof row.response!=='string' || !row.response.trim()
        || row.response.length>4000 || typeof row.playback_observed!=='boolean'
        || (Object.hasOwn(row,'playback_complete') && typeof row.playback_complete!=='boolean')
        || (row.playback_complete===true && !row.playback_observed))
      throw Error('La respuesta tiene un identificador, huella u orden inválido.');
    seen.add(row.stimulus_id);
    return {stimulus_id:row.stimulus_id,video_sha256:row.video_sha256,reader_code:code?.toLowerCase() ?? null,
      presentation:row.presentation,response:row.response,playback_observed:row.playback_observed,
      ...(Object.hasOwn(row,'playback_complete')?{playback_complete:row.playback_complete}:{})};
  });
}

export function reconcileReadings(keys, readings, videos=[]) {
  const byId=new Map(), conflicts=new Set(), incidents=[];
  for (const raw of keys) {
    const key=keyFields(raw), id=key.stimulus_id;
    if (byId.has(id) && JSON.stringify(byId.get(id))!==JSON.stringify(key)) {
      conflicts.add(id);
      incidents.push({code:'conflicting_keys',stimulus_id:id,keys:[byId.get(id),key]});
    }
    else byId.set(id,key);
  }
  const rowsById=new Map();
  const videoById=new Map(videos.map(item=>[item.stimulus_id,item]));
  if (videoById.size!==videos.length) throw Error('Se indicó más de un video para el mismo estímulo.');
  for (const id of videoById.keys()) if (!byId.has(id)) incidents.push({code:'video_without_key',stimulus_id:id});
  for (const row of readings.flatMap(readingRows)) {
    const id=row.stimulus_id;
    if (!byId.has(id)) {incidents.push({code:'no_key',stimulus_id:id,answer:row});continue;}
    if (conflicts.has(id)) {incidents.push({code:'answer_with_conflicting_key',stimulus_id:id,answer:row});continue;}
    if (row.video_sha256!==byId.get(id).video_sha256) {
      incidents.push({code:'answer_hash_mismatch',stimulus_id:id,answer:row});continue;
    }
    if (!rowsById.has(id)) rowsById.set(id,[]);
    rowsById.get(id).push(row);
  }
  const stimuli=[], hashes=new Map();
  for (const [id,key] of byId) {
    if (conflicts.has(id)) continue;
    const video=videoById.get(id);
    const media=video ? video.video_sha256===key.video_sha256 && video.file.size===key.video_bytes
      ? 'verified' : 'mismatch' : 'missing';
    if (media==='mismatch') incidents.push({code:'video_hash_mismatch',stimulus_id:id});
    if (hashes.has(key.video_sha256)) incidents.push({code:'repeated_video',stimulus_id:id,related_id:hashes.get(key.video_sha256)});
    else hashes.set(key.video_sha256,id);
    const clock=key.source_clock;
    if (clock.backward_steps>0 || !clock.first || !clock.last || clock.last.timestamp_us<=clock.first.timestamp_us)
      incidents.push({code:'source_clock',stimulus_id:id});
    const rows=rowsById.get(id) ?? [], coded=new Map(), ambiguous=new Map(), answers=[];
    for (const row of rows) {
      if (row.reader_code===null) {
        answers.push(row);
      } else if (!coded.has(row.reader_code)) {
        coded.set(row.reader_code,row);
      } else if (JSON.stringify(coded.get(row.reader_code))!==JSON.stringify(row)) {
        if (!ambiguous.has(row.reader_code)) ambiguous.set(row.reader_code,[coded.get(row.reader_code)]);
        const alternatives=ambiguous.get(row.reader_code);
        if (!alternatives.some(candidate=>JSON.stringify(candidate)===JSON.stringify(row))) alternatives.push(row);
      }
    }
    for (const [reader,alternatives] of ambiguous) incidents.push({
      code:'conflicting_answers',stimulus_id:id,reader_code:reader,answers:alternatives,
    });
    for (const [reader,row] of coded) if (!ambiguous.has(reader)) answers.push(row);
    const codedPlaybacks=answers.filter(row=>row.reader_code!==null && row.playback_observed).length;
    stimuli.push({...key,media,answers,coded_playbacks:codedPlaybacks});
  }
  return {schema:'lsa-avatar-reading-reconciliation/1',stimuli,incidents};
}

const labels={
  conflicting_keys:'Hay claves distintas para este estímulo.',
  answer_with_conflicting_key:'La respuesta tiene más de una clave posible para el estímulo.',
  no_key:'Hay una respuesta sin clave.',
  answer_hash_mismatch:'La respuesta corresponde a otra huella de video.',
  conflicting_answers:'El mismo código de lector tiene dos respuestas incompatibles.',
  video_hash_mismatch:'El video elegido difiere de la clave.',
  video_without_key:'Hay un video sin clave.',
  repeated_video:'La misma grabación está identificada como otro estímulo.',
  source_clock:'El reloj fuente presenta retrocesos o un tramo sin avance.',
};
const mediaLabels={verified:'Video cotejado',mismatch:'El video no coincide',missing:'Video sin cotejar'};

async function parseFiles(files) {
  if (files.length>64) throw Error('Elegí hasta 64 archivos JSON de cada tipo.');
  const results=[];
  for (const file of files) {
    if (file.size>128*1024) throw Error('Cada archivo JSON puede pesar hasta 128 KiB.');
    try {results.push(JSON.parse(await file.text()));}
    catch {throw Error('No se pudo abrir '+file.name+'.');}
  }
  return results;
}

function setupCoordinator() {
  const $=id=>document.getElementById(id);
  const form=$('review-upload'), results=$('review-results'), status=$('review-status');
  const wrap=$('review-stimuli'), detail=$('review-incidents'), list=$('review-incidents-list');
  const button=$('review-verify');
  let report=null;
  function text(tag,content,className='') {
    const element=document.createElement(tag);
    element.textContent=content;
    if (className) element.className=className;
    return element;
  }
  form.onchange=()=>{report=null;results.hidden=true;status.textContent='';};
  form.onsubmit=async event=>{
    event.preventDefault();
    results.hidden=true;report=null;button.disabled=true;
    const inputs=[...form.querySelectorAll('input')];
    inputs.forEach(input=>{input.disabled=true;});
    status.textContent='Cotejando huellas…';
    try {
      const keys=await parseFiles($('review-keys').files);
      const answers=await parseFiles($('review-answers').files);
      const files=Array.from($('review-videos').files);
      report=reconcileReadings(keys,answers,files.length ? await prepareStimuli(files) : []);
      wrap.replaceChildren(...report.stimuli.map(item=>{
        const card=document.createElement('article');
        card.className='panel review-stimulus';
        card.append(text('h3','Estímulo '+item.stimulus_id),
          text('p',mediaLabels[item.media]+' · '+item.coded_playbacks+' códigos con reproducción registrada'),
          text('p',item.source.reference_text || 'La clave no trae referencia.','review-reference'));
        const provenance=document.createElement('details');
        provenance.append(text('summary','Origen y huellas'),
          text('p',[item.source.dataset,item.source.clip_id ?? item.source.package_id].filter(Boolean).join(' · ')
            || 'La clave no identifica el origen.'),
          text('p','Estímulo '+item.video_sha256,'review-digest'));
        if (item.source.source_video_sha256)
          provenance.append(text('p','Video fuente '+item.source.source_video_sha256,'review-digest'));
        card.append(provenance);
        const list=document.createElement('ul');
        for (const answer of item.answers) {
          const li=document.createElement('li');
          li.append(text('strong',answer.reader_code || 'Sin código'),
            text('p',answer.response,'review-response'));
          if (answer.playback_complete===true) li.append(text('small','Reproducción completa registrada'));
          else if (answer.playback_complete===false) li.append(text('small','Reproducción incompleta'));
          else if (!answer.playback_observed) li.append(text('small','Sin reproducción registrada'));
          list.append(li);
        }
        card.append(item.answers.length ? list : text('p','Todavía no hay respuestas vinculadas.'));
        return card;
      }));
      list.replaceChildren(...report.incidents.map(item=>text('li',labels[item.code]+' '+item.stimulus_id
        +(item.reader_code || item.answer?.reader_code ? ' · '+(item.reader_code ?? item.answer.reader_code) : ''))));
      detail.hidden=!report.incidents.length;
      if (!detail.hidden) detail.open=true;
      results.hidden=false;
      status.textContent=report.stimuli.length+' estímulos · '+report.incidents.length+' incidencias.';
      $('review-title').focus();
    } catch (error) {status.textContent=error.message;}
    finally {button.disabled=false;inputs.forEach(input=>{input.disabled=false;});}
  };
  $('review-save').onclick=()=>{
    if (!report) return;
    const uri=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)+'\n'],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=uri;link.download='cotejo-lecturas-lsa.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(uri),5000);
  };
}

if (typeof document!=='undefined' && document.getElementById('review-upload')) setupCoordinator();
