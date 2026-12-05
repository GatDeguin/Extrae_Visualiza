import {createRepertoire,matchSigns} from './signer-repertoire.mjs';

export function setupSigner({catalog,resetPlayer,prepareAvatar,playClip}) {
  const el=id=>document.getElementById('signer-'+id);
  const panel=el('panel'), text=el('text'), status=el('status'), matches=el('matches'), examples=el('example');
  const source=document.getElementById('source-signer');
  const repertoire=createRepertoire(catalog,['/explorar/','/explorar/index.html'].includes(location.pathname));
  let session, action, asr, mic, index, fitRetrieval, retrieval, suggestion, spans=[], queue=[], position=0, phase='', recent=new Map();
  const controls=()=>{
    const busy=['requesting','recording','transcribing','opening','playing','importing'].includes(phase);
    el('stop').disabled=!busy;
    el('mic').disabled=!index || (busy && phase!=='recording');
    el('mic').textContent=phase==='recording'?'Terminar dictado':'Dictar con micrófono';
    el('audio').disabled=!index || busy;
    el('play').disabled=busy || !spans.some(span=>span.entry);
    el('play').textContent=spans.some(span=>span.type==='missing')?'Reproducir coincidencias':'Reproducir señas';
    el('files').disabled=!index || busy;
    el('accept').disabled=!suggestion || busy;
    examples.disabled=!index || busy;
  };
  function show(message) { status.textContent=message; controls(); }
  function cancel() {
    action?.abort(); action=null;
    mic?.cancel(); mic=null;
    queue=[]; position=0; recent.clear();
    for (const item of matches.children) item.removeAttribute('aria-current');
    phase='';
  }
  function stop() { cancel(); resetPlayer(); show('Detenido. Podés editar el texto o volver a reproducir.'); }
  function playbackFailed(error) { cancel(); resetPlayer(); show('No se pudo continuar la seña. '+error.message); }
  function begin(nextPhase) {
    cancel(); resetPlayer(); action=new AbortController(); phase=nextPhase;
    controls();
    return action.signal;
  }
  function preview() {
    spans=index ? matchSigns(text.value,index) : [];
    suggestion=spans.some(span=>span.type==='missing') ? retrieval?.suggest(text.value) : null;
    el('suggestion').hidden=!suggestion;
    el('suggested-text').textContent=suggestion ? 'Sugerencia del modelo por similitud de texto · '+
      (suggestion.entry.row.dataset==='lsat'?'frase de LSA-T':'seña de LSA64')+' «'+suggestion.entry.row.text+'».':'';
    matches.replaceChildren();
    for (const span of spans) {
      const item=document.createElement('li'); item.dataset.type=span.type;
      item.textContent=span.type==='missing' ? 'Sin seña · '+span.text :
        (span.type==='phrase'?'Frase LSA-T · ':'Seña LSA64 · ')+span.entry.row.text;
      matches.append(item);
    }
    controls();
  }
  function refresh() {
    if (!session) return;
    index=repertoire.index();
    retrieval=fitRetrieval?.(index);
    examples.replaceChildren(new Option('Elegí una seña o frase',''));
    for (const [name,entries] of [['Señas aisladas · LSA64',index.labels],['Frases completas · LSA-T',index.phrases]]) {
      if (!entries.size) continue;
      const group=document.createElement('optgroup'); group.label=name;
      const sorted=Array.from(entries.values(),entry=>entry.row.text).sort((a,b)=>a.localeCompare(b,'es'));
      for (const label of sorted) group.append(new Option(label,label));
      examples.append(group);
    }
    el('sources').textContent=index.labels.size+' etiquetas de LSA64 y '+index.phraseCount+' frases de LSA-T. '+
      'Las poses originales se descargan al reproducir. Las secuencias H553 locales tienen prioridad. '+
      'En LSA-T se usan referencias de ajuste con el subtítulo del fragmento completo. '+repertoire.warning;
    preview();
  }
  async function enter() {
    session?.abort(); session=new AbortController();
    const {signal}=session;
    panel.hidden=false; source.setAttribute('aria-expanded','true');
    show('Cargando el repertorio…');
    text.focus({preventScroll:true});
    try {
      const [,module]=await Promise.all([repertoire.load(signal),import('./signer-retrieval.mjs').catch(()=>null)]);
      signal.throwIfAborted();
      fitRetrieval=module?.fitSignRetrieval;
      refresh();
      show(repertoire.warning || 'Elegí una referencia, escribí o dictá en español.');
    } catch (error) {if (!signal.aborted) show(error.message);}
  }
  function suspend() {
    if (!session) return;
    stop(); asr?.releaseASR();
  }
  function leave() {
    session?.abort(); session=null;
    cancel(); asr?.releaseASR();
    index=null; panel.hidden=true; source.setAttribute('aria-expanded','false');
  }
  async function next() {
    const signal=action?.signal;
    if (!signal || signal.aborted) return;
    const span=queue[position];
    if (!span) {
      phase=''; recent.clear(); action=null;
      const message=queue[0]?.type==='suggestion'?'Sugerencia reproducida · '+queue[0].entry.row.text+'.' :
        spans[0]?.type==='phrase'?'Frase completa reproducida.':'Señas reproducidas · '+queue.length+'.';
      show(message+(spans.some(s=>s.type==='missing')?' Los tramos marcados quedaron sin reproducir.':''));
      return;
    }
    phase='opening';
    const info=(position+1)+' de '+queue.length+' · '+span.entry.row.text;
    show('Preparando '+info);
    try {
      const clip=recent.get(span.entry) || await repertoire.open(span.entry,signal);
      signal.throwIfAborted();
      await prepareAvatar(signal,position===0);
      signal.throwIfAborted();
      if (!recent.has(span.entry)) {
        if (recent.size>=2) recent.delete(recent.keys().next().value);
        recent.set(span.entry,clip);
      }
      for (const [i,item] of Array.from(matches.children).entries()) {
        if (spans[i]===span) item.setAttribute('aria-current','true');
        else item.removeAttribute('aria-current');
      }
      phase='playing'; playClip(clip);
      show('En el avatar · '+info);
    } catch (error) {
      if (signal.aborted) return;
      cancel();
      show('No se pudo reproducir «'+span.entry.row.text+'». '+error.message);
    }
  }
  function play(useSuggestion=false) {
    const chosen=useSuggestion && suggestion ? [{type:'suggestion',entry:suggestion.entry}] : spans.filter(span=>span.entry);
    if (!index || !chosen.length) return;
    begin('opening');
    queue=chosen;
    next();
  }
  function ended() { if (phase==='playing') {position++; next();} }

  async function speechModule() {
    asr ??= await import('./signer-asr.mjs');
    const mb=asr.ASR_INFO.downloadMB;
    if (mb) el('asr-note').textContent='La transcripción corre en este dispositivo. El primer uso de voz carga unos '+mb+' MB. Podés dictar hasta '+asr.ASR_INFO.maxSeconds+' segundos por vez.';
    return asr;
  }
  async function transcribe(blob,signal) {
    const speech=await speechModule();
    signal.throwIfAborted();
    phase='transcribing';
    show('Transcribiendo en español…');
    const result=await speech.transcribeAudio(blob,{signal,onProgress:message=>{if (!signal.aborted) show(message);}});
    signal.throwIfAborted();
    phase=''; action=null;
    if (!result.trim()) {show('No se reconocieron palabras. Volvé a dictar o escribí el texto.');return;}
    text.value=result; preview();
    if (spans.length===1 && spans[0].entry) play();
    else if (spans.length && spans.every(span=>span.entry)) show('Se encontraron señas aisladas en el orden del español. Revisá el texto y elegí si querés reproducirlas.');
    else show('Revisá la transcripción y los tramos sin seña. Podés editar el texto.');
  }
  function failed(error,signal) {
    if (signal.aborted) return;
    cancel();
    show(error.message || 'No se pudo transcribir el audio. Podés escribir el texto.');
  }
  async function finishRecording() {
    if (phase!=='recording' || !mic) return;
    const {signal}=action;
    phase='transcribing'; show('Preparando el audio…');
    try {
      const blob=await mic.stop();
      signal.throwIfAborted(); mic=null;
      await transcribe(blob,signal);
    } catch (error) {failed(error,signal);}
  }
  el('mic').onclick=async()=>{
    if (phase==='recording') {finishRecording();return;}
    const signal=begin('requesting'); show('Solicitando el micrófono…');
    try {
      const speech=await speechModule(); signal.throwIfAborted();
      const capture=await speech.startMicrophone({signal,onLimit:finishRecording});
      if (signal.aborted) {capture.cancel();return;}
      mic=capture; phase='recording'; show('Escuchando. Tocá «Terminar dictado» para ver la transcripción.');
    } catch (error) {failed(error,signal);}
  };
  el('audio').onchange=async event=>{
    const file=event.target.files[0]; event.target.value='';
    if (!file) return;
    const signal=begin('transcribing');
    try {await transcribe(file,signal);} catch (error) {failed(error,signal);}
  };
  el('files').onchange=async event=>{
    const files=Array.from(event.target.files); event.target.value='';
    if (!files.length) return;
    const signal=begin('importing'), messages=[];
    show('Leyendo secuencias H553…');
    for (const file of files) {
      try {messages.push('Agregada · '+await repertoire.addFile(file,signal));}
      catch (error) {if (!signal.aborted) messages.push(file.name+' · '+error.message);}
      if (signal.aborted) return;
    }
    phase=''; action=null; refresh(); show(messages.join(' '));
  };
  text.oninput=()=>{cancel(); resetPlayer(); preview(); status.textContent='';};
  examples.onchange=()=>{
    if (!examples.value) return;
    text.value=examples.value; examples.value='';
    text.oninput(); play();
  };
  el('play').onclick=()=>play();
  el('accept').onclick=()=>play(true);
  el('stop').onclick=stop;
  return {enter,leave,suspend,ended,refresh,playbackFailed,get active(){return Boolean(session);}};
}
