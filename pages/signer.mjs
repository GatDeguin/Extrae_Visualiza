import {availableModalities,createRepertoire,matchCompleteUtterance} from './signer-repertoire.mjs';

export function setupSigner({catalog,resetPlayer,prepareAvatar,playClip}) {
  const el=id=>document.getElementById('signer-'+id);
  const panel=el('panel'), text=el('text'), status=el('status'), matches=el('matches'), examples=el('example');
  const recover=el('recover'), files=el('files');
  const source=document.getElementById('source-signer');
  const repertoire=createRepertoire(catalog,['/explorar/','/explorar/index.html'].includes(location.pathname));
  let session, action, asr, mic, index, match, phase='';
  const controls=()=>{
    const busy=['requesting','recording','transcribing','opening','playing','importing'].includes(phase);
    el('stop').disabled=!busy;
    el('mic').disabled=!index || (busy && phase!=='recording');
    el('mic').textContent=phase==='recording'?'Terminar dictado':'Dictar con micrófono';
    el('audio').disabled=!index || busy;
    el('play').disabled=busy || !match?.entry;
    el('files').disabled=!index || busy;
    examples.disabled=!index || busy;
  };
  function show(message) { status.textContent=message; controls(); }
  function cancel() {
    action?.abort(); action=null;
    mic?.cancel(); mic=null;
    recover.hidden=true;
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
    match=index ? matchCompleteUtterance(text.value,index) : null;
    matches.replaceChildren();
    if (match) {
      const item=document.createElement('li'); item.dataset.type=match.type;
      item.textContent=match.type==='missing' ? 'Sin coincidencia completa en el repertorio.' :
        (match.type==='phrase'?'Secuencia documentada de LSA-T · ':'Seña aislada de LSA64 · ')+match.entry.row.text;
      matches.append(item);
      if (match.type==='missing') for (const candidate of availableModalities(text.value,index)) {
        const option=document.createElement('li');
        const accept=document.createElement('button');
        accept.type='button';
        accept.textContent='Usar '+candidate.mode+' · '+candidate.text;
        accept.onclick=()=>{
          text.value=candidate.text;
          text.oninput();
          text.focus({preventScroll:true});
          show('Referencia seleccionada. Revisá el texto y elegí Reproducir.');
        };
        option.append(accept); matches.append(option);
      }
    }
    controls();
  }
  function refresh() {
    if (!session) return;
    index=repertoire.index();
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
      await repertoire.load(signal);
      signal.throwIfAborted();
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
  async function play() {
    if (!index || !match?.entry) return;
    const {entry}=match;
    const signal=begin('opening');
    show('Preparando «'+entry.row.text+'»…');
    try {
      const clip=await repertoire.open(entry,signal);
      signal.throwIfAborted();
      await prepareAvatar(signal,true);
      signal.throwIfAborted();
      matches.firstElementChild?.setAttribute('aria-current','true');
      phase='playing'; playClip(clip);
      show('En el avatar · '+entry.row.text);
    } catch (error) {
      if (signal.aborted) return;
      cancel();
      recover.hidden=false;
      show('No se pudo reproducir «'+entry.row.text+'». '+error.message);
    }
  }
  function ended() {
    if (phase!=='playing') return;
    cancel();
    show('Secuencia de referencia reproducida.');
  }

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
    if (match?.entry) show('Coincidencia completa. Revisá la transcripción y elegí Reproducir.');
    else show('Revisá la transcripción y los signos de pregunta o exclamación.');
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
  recover.onclick=()=>{
    el('repertoire').open=true;
    files.focus({preventScroll:true});
    files.click();
  };
  files.onchange=async event=>{
    const selected=Array.from(event.target.files); event.target.value='';
    if (!selected.length) return;
    const signal=begin('importing'), messages=[];
    show('Leyendo secuencias H553…');
    for (const file of selected) {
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
  el('stop').onclick=stop;
  return {enter,leave,suspend,ended,refresh,playbackFailed,get active(){return Boolean(session);}};
}
