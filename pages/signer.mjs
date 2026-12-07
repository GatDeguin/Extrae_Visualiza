import {availableModalities,availableMoneyNotation,createRepertoire,matchCompleteUtterance,searchRepertoire} from './signer-repertoire.mjs';
import {downloadRepertoireFile,makeRepertoireRequest} from './repertoire-requests.mjs';
import {compareTranscripts} from './signer-transcript.mjs';
import {parkDraft,returnToLsa,takeDraft,turnKey} from './signer-turns.mjs';

const engines={device:'Whisper Tiny en este dispositivo',studio:'Whisper Small en la PC'};

export function setupSigner({catalog,resetPlayer,prepareAvatar,playClip}) {
  const el=id=>document.getElementById('signer-'+id);
  const panel=el('panel'), text=el('text'), status=el('status'), matches=el('matches'), examples=el('example');
  const recover=el('recover'), files=el('files');
  const reviewNotice=el('track-review'), reviewPlay=el('play-review');
  const speed=el('speed');
  const search=el('search'), query=el('query'), queryKind=el('query-kind'), queryResults=el('query-results');
  const queryStatus=el('query-status'), queryPages=el('query-pages');
  const queryBack=el('query-back'), queryNext=el('query-next'), pageSize=8;
  const audioReview=el('audio-review'), audioPreview=el('audio-preview'), audioStatus=el('audio-status');
  const engine=el('engine'), compare=el('audio-compare');
  const voiceMode=el('mode-voice'), writeMode=el('mode-write');
  const referenceKind=el('reference-kind');
  const source=document.getElementById('source-signer');
  const localStudio=['/explorar/','/explorar/index.html'].includes(location.pathname);
  const backToLsa=el('return-lsa');
  const repertoire=createRepertoire(catalog,localStudio);
  let session, action, asr, mic, index, match, phase='', awaitingText=false;
  let lastAudio, lastAudioUrl, lastEngine, secondaryText, secondaryEngine;
  let savedRequest, replay;
  let chosenKind='all', queryOffset=0, queryTotal=0;
  const alternateEngine=()=>lastEngine==='studio'?'device':'studio';
  const resolving=()=>secondaryText!==undefined;
  function setVoiceMode(voice) {
    el('voice-actions').hidden=!voice;
    voiceMode.setAttribute('aria-pressed',String(voice));
    writeMode.setAttribute('aria-pressed',String(!voice));
  }
  voiceMode.onclick=()=>setVoiceMode(true);
  writeMode.onclick=()=>{setVoiceMode(false);text.focus();};
  const controls=()=>{
    const busy=['requesting','recording','transcribing','comparing','opening','playing','importing'].includes(phase);
    const unresolved=resolving();
    writeMode.disabled=unresolved || ['requesting','recording','transcribing','comparing'].includes(phase);
    el('stop').disabled=!busy;
    el('mic').disabled=!index || (busy && phase!=='recording');
    el('mic').textContent=phase==='recording'?'Terminar dictado':'Dictar con micrófono';
    el('audio').disabled=!index || busy;
    el('audio-retry').disabled=busy || !lastAudio;
    engine.disabled=!index || busy || unresolved;
    const alternative=alternateEngine();
    compare.hidden=!repertoire.smallTranscription && alternative==='studio';
    compare.textContent='Comparar con '+engines[alternative];
    compare.disabled=busy || unresolved || !lastAudio || compare.hidden;
    el('audio-use-alternative').disabled=busy || !unresolved;
    el('audio-keep-current').disabled=busy || !unresolved;
    const pending=match?.entry?.trackReview;
    const save=el('save-request');
    save.hidden=match?.type!=='missing' || Boolean(repertoire.warning);
    save.disabled=busy || unresolved || save.hidden;
    el('play').disabled=busy || unresolved || !match?.entry || Boolean(pending);
    reviewPlay.hidden=!pending;
    reviewPlay.disabled=busy || unresolved || !pending;
    speed.disabled=!index || busy || unresolved;
    el('files').disabled=!index || busy;
    examples.disabled=!index || busy || unresolved;
    query.disabled=queryKind.disabled=!index || busy || unresolved;
    queryBack.disabled=busy || unresolved || queryOffset===0;
    queryNext.disabled=busy || unresolved || queryOffset+pageSize>=queryTotal;
    for (const list of [queryResults,matches]) {
      for (const button of list.querySelectorAll('button')) button.disabled=busy || unresolved;
    }
  };
  function show(message) { status.textContent=message; controls(); }
  function clearComparison() {
    secondaryText=undefined;
    secondaryEngine=undefined;
    el('audio-alternative').hidden=true;
    el('audio-current-text').textContent='';
    el('audio-alternative-text').textContent='';
  }
  function renderComparison() {
    if (!resolving()) return;
    const views=[el('audio-current-text'),el('audio-alternative-text')];
    compareTranscripts(text.value,secondaryText).forEach((segments,index)=>{
      const nodes=segments.map(({text,changed})=>{
        if (!changed) return document.createTextNode(text);
        const mark=document.createElement('mark');
        mark.textContent=text;
        return mark;
      });
      views[index].replaceChildren(...(nodes.length ? nodes : ['Sin texto.']));
    });
  }
  function discardAudio() {
    if (lastAudioUrl) {
      audioPreview.pause();
      audioPreview.removeAttribute('src');
      audioPreview.load();
      URL.revokeObjectURL(lastAudioUrl);
    }
    lastAudio=lastAudioUrl=lastEngine=undefined;
    audioReview.open=false;
    audioReview.hidden=true;
    audioStatus.hidden=true;
    audioStatus.textContent='';
    clearComparison();
  }
  function rememberAudio(blob,maxBytes) {
    if (blob===lastAudio) return;
    discardAudio();
    if (!blob.size || blob.size>maxBytes) return;
    lastAudio=blob;
    lastAudioUrl=URL.createObjectURL(blob);
    audioPreview.src=lastAudioUrl;
    audioReview.hidden=false;
  }
  function cancel() {
    action?.abort(); action=null;
    mic?.cancel(); mic=null;
    recover.hidden=true;
    for (const item of matches.children) item.removeAttribute('aria-current');
    phase='';
  }
  function stop() {
    audioPreview.pause();
    cancel(); resetPlayer();
    show(match?.entry ? 'Detenido. Podés editar el texto o volver a reproducir.' :
      'Detenido. Podés editar el texto o volver a dictar.');
  }
  function playbackFailed(error) {
    replay=undefined;
    cancel(); resetPlayer(); show('No se pudo continuar la seña. '+error.message);
  }
  function begin(nextPhase) {
    audioPreview.pause();
    if (nextPhase!=='opening') replay=undefined;
    cancel(); resetPlayer(); action=new AbortController(); phase=nextPhase;
    if (nextPhase==='requesting' || nextPhase==='transcribing') {
      clearComparison();
      awaitingText=true;
      preview();
    } else {
      controls();
    }
    return action.signal;
  }
  function editReference(kind='all') {
    chosenKind=kind;
    replay=undefined;
    cancel(); resetPlayer(); awaitingText=false; preview();
    renderComparison();
    status.textContent='';
  }
  function chooseReference(value, kind) {
    clearComparison();
    text.value=value;
    editReference(kind);
    text.focus({preventScroll:false});
    show('Referencia seleccionada. Revisá el texto y elegí Reproducir.');
  }
  function renderSearch() {
    if (!index || !search.open) return;
    const page=searchRepertoire(query.value,index,{kind:queryKind.value,offset:queryOffset,limit:pageSize});
    queryOffset=page.start; queryTotal=page.total;
    queryStatus.textContent=page.total
      ? 'Mostrando '+(page.start+1)+' a '+(page.start+page.entries.length)+' de '+page.total+' referencias.'
      : 'No hay referencias con ese fragmento.';
    queryPages.hidden=page.total<=pageSize;
    queryResults.replaceChildren(...page.entries.map(entry=>{
      const item=document.createElement('li'), button=document.createElement('button');
      const label=document.createElement('span'), source=document.createElement('small');
      const isolated=entry.row.dataset==='lsa64';
      button.type='button';
      label.textContent=entry.row.text;
      source.textContent=entry.trackReview ? 'Atribución de pista pendiente · LSA-T' : isolated ? 'Seña aislada · LSA64'
        : entry.editorial ? 'Enunciado completo · Referencia editorial local de LSA-T' : 'Enunciado completo · LSA-T';
      button.append(label,source);
      button.onclick=()=>chooseReference(entry.row.text,isolated?'label':'phrase');
      item.append(button);
      return item;
    }));
    controls();
  }
  search.ontoggle=()=>{if (search.open) renderSearch();};
  query.oninput=queryKind.onchange=()=>{queryOffset=0;renderSearch();};
  queryBack.onclick=()=>{queryOffset-=pageSize;renderSearch();queryResults.querySelector('button')?.focus();};
  queryNext.onclick=()=>{queryOffset+=pageSize;renderSearch();queryResults.querySelector('button')?.focus();};
  function preview() {
    match=index && !awaitingText ? matchCompleteUtterance(text.value,index,chosenKind) : null;
    const pending=match?.entry?.trackReview;
    referenceKind.hidden=!match || match.type==='missing';
    referenceKind.textContent=pending ? 'En revisión' : match?.type==='phrase' ? 'Secuencia completa' : 'Seña aislada';
    el('reference-empty').hidden=Boolean(match);
    reviewNotice.hidden=!pending;
    reviewNotice.textContent=pending ? 'Atribución del enunciado pendiente. El avatar usa el panel '
      +(pending.panel==='right'?'derecho':'izquierdo')+'. Entre los cuadros '+pending.first_frame+' y '+pending.last_frame+
      ' faltan manos observadas en esa pista. En '+pending.other_complete_hands_frames+' de '+
      (pending.last_frame-pending.first_frame+1)+' cuadros, la otra pista tiene al menos una mano completa.' : '';
    matches.replaceChildren();
    if (match) {
      const item=document.createElement('li'); item.dataset.type=match.type;
      const money=match.type==='missing' ? availableMoneyNotation(text.value,index,chosenKind) : null;
      const phrase=pending ? 'Texto editorial · ' : match.entry?.editorial ?
        'Referencia editorial local de LSA-T · ' : 'Secuencia documentada de LSA-T · ';
      if (money) item.textContent='El repertorio escribe el importe de otra forma.';
      else if (match.type==='missing') item.textContent='Sin coincidencia completa en el repertorio.';
      else item.textContent=(match.type==='phrase'?phrase:'Seña aislada de LSA64 · ')+match.entry.row.text;
      matches.append(item);
      if (match.type==='missing') for (const candidate of availableModalities(text.value,index)) {
        const option=document.createElement('li');
        const accept=document.createElement('button');
        accept.type='button';
        accept.textContent='Usar '+candidate.mode+' · '+candidate.text;
        accept.onclick=()=>chooseReference(candidate.text,'phrase');
        option.append(accept); matches.append(option);
      }
      if (match.type==='missing') {
        if (money) {
          const option=document.createElement('li'), use=document.createElement('button');
          use.type='button';
          use.textContent='Revisar referencia con el mismo importe · '+money.row.text;
          use.onclick=()=>chooseReference(money.row.text,'phrase');
          option.append(use); matches.append(option);
        }
        const option=document.createElement('li'), browse=document.createElement('button');
        browse.type='button';
        browse.textContent='Buscar una referencia disponible';
        browse.setAttribute('aria-controls',search.id);
        browse.onclick=()=>{search.open=true;query.focus();};
        option.append(browse); matches.append(option);
      }
    }
    controls();
  }
  function refresh() {
    if (!session) return;
    replay=undefined;
    index=repertoire.index();
    el('engine-field').hidden=!repertoire.smallTranscription;
    el('engine-label').hidden=repertoire.smallTranscription;
    if (!repertoire.smallTranscription) engine.value='device';
    showEngine();
    examples.replaceChildren(new Option('Elegí una seña o frase',''));
    for (const [name,entries] of [['Señas aisladas · LSA64',index.labels],['Frases completas · LSA-T',index.phrases]]) {
      if (!entries.size) continue;
      const group=document.createElement('optgroup'); group.label=name;
      const sorted=Array.from(entries.values(),entry=>entry.row.text).sort((a,b)=>a.localeCompare(b,'es'));
      for (const label of sorted) group.append(new Option(label,label));
      examples.append(group);
    }
    const editorial=index.editorialCount ? index.editorialCount+' referencias editoriales locales con puntos H553. ' : '';
    const visible=index.phraseCount>index.phrases.size ? index.phrases.size+' enunciados con texto disponible para buscar. ' : '';
    el('sources').textContent=index.labels.size+' etiquetas de LSA64 y '+index.phraseCount+' frases de LSA-T. '+editorial+visible+
      'Las poses originales se descargan al reproducir. Las secuencias H553 locales tienen prioridad. '+
      'En LSA-T se usan referencias de ajuste con el subtítulo del fragmento completo. '+repertoire.warning;
    preview();
    renderSearch();
  }
  async function enter() {
    session?.abort(); session=new AbortController();
    replay=undefined;
    discardAudio();
    const {signal}=session;
    panel.hidden=false; source.setAttribute('aria-expanded','true');
    show('Cargando el repertorio…');
    text.focus({preventScroll:true});
    try {
      await repertoire.load(signal);
      signal.throwIfAborted();
      const route=new URL(location.href);
      let draft;
      if (localStudio && route.searchParams.get('turn')==='1') {
        try { draft=takeDraft(sessionStorage,turnKey(route)); }
        catch { /* El navegador puede deshabilitar el almacenamiento de la pestaña. */ }
      }
      if (draft) {
        text.value=draft.text;
        chosenKind=draft.kind;
        engine.value=draft.engine;
        awaitingText=draft.awaitingText;
      }
      refresh();
      show(repertoire.warning || (draft?.text ? 'Borrador recuperado. Revisá el español antes de reproducir.' :
        'Elegí una referencia, escribí o dictá en español.'));
    } catch (error) {if (!signal.aborted) show(error.message);}
  }
  function suspend() {
    if (!session) return;
    replay=undefined;
    stop(); asr?.releaseASR();
  }
  function leave() {
    session?.abort(); session=null;
    replay=undefined;
    cancel(); asr?.releaseASR();
    discardAudio();
    savedRequest=undefined;
    index=null; panel.hidden=true; source.setAttribute('aria-expanded','false');
  }
  async function play({inspection=false}={}) {
    if (resolving()) {
      show('Elegí qué transcripción conservar antes de reproducir.');
      return;
    }
    if (!index || !match?.entry) return;
    const {entry}=match;
    if (entry.trackReview && !inspection) return;
    const signal=begin('opening');
    show(inspection ? 'Abriendo la pista para revisión…' : 'Preparando «'+entry.row.text+'»…');
    try {
      const clip=!inspection && replay?.entry===entry ? replay.clip : await repertoire.open(entry,signal,{inspection});
      signal.throwIfAborted();
      await prepareAvatar(signal,true);
      signal.throwIfAborted();
      matches.firstElementChild?.setAttribute('aria-current','true');
      phase='playing'; playClip(clip, Number(speed.value) || 1);
      if (entry.editorial && !inspection) replay={entry,clip};
      show(inspection ? 'En el avatar · Pista en revisión.' : 'En el avatar · '+entry.row.text);
    } catch (error) {
      if (signal.aborted) return;
      replay=undefined;
      cancel();
      recover.hidden=false;
      show('No se pudo reproducir «'+entry.row.text+'». '+error.message);
    }
  }
  function ended() {
    if (phase!=='playing') return;
    cancel();
    show(match?.entry?.trackReview ? 'Pista de revisión reproducida.' : 'Secuencia de referencia reproducida.');
  }

  function showEngine() {
    el('asr-note').textContent=engine.value==='studio'
      ? 'El audio se envía a la PC del Estudio para transcribirlo con Whisper Small. Podés dictar hasta 30 segundos por vez.'
      : 'La transcripción corre en este dispositivo. El primer uso de voz carga unos 55 MB. Podés dictar hasta 30 segundos por vez.';
  }
  engine.onchange=showEngine;
  async function speechModule() {
    return asr ??= await import('./signer-asr.mjs');
  }
  function readSpeech(speech,blob,signal,chosen) {
    if (chosen==='studio') {
      show('Whisper Small está transcribiendo en la PC del Estudio…');
      return speech.transcribeOnStudio(blob,signal);
    }
    return speech.transcribeAudio(blob,{signal,onProgress:message=>{if (!signal.aborted) show(message);}});
  }
  async function transcribe(blob,signal) {
    const speech=await speechModule();
    signal.throwIfAborted();
    rememberAudio(blob,speech.ASR_INFO.maxBytes);
    lastEngine=engine.value;
    phase='transcribing';
    show('Transcribiendo en español…');
    const result=await readSpeech(speech,blob,signal,lastEngine);
    signal.throwIfAborted();
    phase=''; action=null;
    if (!result.trim()) {show('No se reconocieron palabras. Volvé a dictar o escribí el texto.');return;}
    awaitingText=false;
    chosenKind='all';
    text.value=result; preview();
    if (match?.entry?.trackReview) show('Revisá la transcripción.');
    else if (match?.entry) show('Coincidencia completa. Revisá la transcripción y elegí Reproducir.');
    else show('Revisá el enunciado completo, incluidas las cifras, las negaciones y la puntuación.');
  }
  function failed(error,signal) {
    if (signal.aborted) return;
    cancel();
    const message=error.message || 'No se pudo transcribir el audio. Podés escribir el texto.';
    show(awaitingText && text.value.trim() ? message+' El campo conserva el texto anterior.' : message);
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
    discardAudio();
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
    discardAudio();
    const signal=begin('transcribing');
    try {await transcribe(file,signal);} catch (error) {failed(error,signal);}
  };
  el('audio-retry').onclick=async()=>{
    if (!lastAudio) return;
    const signal=begin('transcribing');
    try {await transcribe(lastAudio,signal);} catch (error) {failed(error,signal);}
  };
  compare.onclick=async()=>{
    if (compare.disabled) return;
    const alternative=alternateEngine();
    const signal=begin('comparing');
    clearComparison();
    try {
      const speech=await speechModule();
      signal.throwIfAborted();
      const result=await readSpeech(speech,lastAudio,signal,alternative);
      signal.throwIfAborted();
      phase=''; action=null;
      if (result.trim().normalize('NFC')===text.value.trim().normalize('NFC')) {
        show('La segunda transcripción coincide con el texto. Podés escuchar el audio para revisar el enunciado.');
        return;
      }
      secondaryText=result;
      secondaryEngine=alternative;
      el('audio-alternative-engine').textContent=engines[alternative];
      renderComparison();
      el('audio-alternative').hidden=false;
      show('Compará la transcripción alternativa con el audio y elegí cuál conservar antes de reproducir.');
    } catch (error) {failed(error,signal);}
  };
  el('audio-use-alternative').onclick=()=>{
    if (!resolving()) return;
    text.value=secondaryText;
    lastEngine=secondaryEngine;
    clearComparison();
    editReference();
    text.focus();
    show('Transcripción seleccionada. Revisá el enunciado y elegí Reproducir si hay una coincidencia.');
  };
  el('audio-keep-current').onclick=()=>{
    if (!resolving()) return;
    clearComparison();
    awaitingText=false;
    preview();
    text.focus();
    show('Se conservó el texto actual.');
  };
  audioPreview.onerror=()=>{
    if (!lastAudioUrl) return;
    audioStatus.hidden=false;
    audioStatus.textContent='El navegador no pudo reproducir este audio.';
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
  text.oninput=()=>editReference();
  if (localStudio) {
    backToLsa.hidden=false;
    const parkResponse=event=>{
      if (resolving() || ['requesting','recording','transcribing','comparing','importing'].includes(phase)) {
        event.preventDefault();
        show(resolving() ? 'Elegí qué transcripción conservar antes de cambiar de turno.' :
          'Terminá o detené la operación en curso antes de cambiar de turno.');
        return;
      }
      let parked=false;
      try { parked=parkDraft(sessionStorage,{text:text.value,kind:chosenKind,engine:engine.value,awaitingText},turnKey(new URL(location.href))); }
      catch { /* Un campo vacío permite continuar sin almacenamiento. */ }
      if (text.value && !parked) {
        event.preventDefault();
        show('El navegador no pudo guardar el borrador. Copialo o vaciá el campo para continuar.');
      }
    };
    for (const link of [backToLsa,el('nav-lsa')]) {
      link.href=returnToLsa(new URL(location.href)).href;
      link.addEventListener('click',parkResponse);
    }
  }
  el('save-request').onclick=()=>{
    if (!index || repertoire.warning || match?.type!=='missing' || el('save-request').disabled) return;
    const value=text.value.trim().normalize('NFC');
    const scope=localStudio?'estudio':'estatico';
    const phrases=index.phraseCount, labels=index.labels.size;
    try {
      if (savedRequest?.text!==value || savedRequest.phrases!==phrases || savedRequest.labels!==labels)
        savedRequest=makeRepertoireRequest(value,{scope,phrases,labels});
      downloadRepertoireFile(savedRequest,`consulta-repertorio-${savedRequest.id.slice(0,12)}.json`);
      show('Consulta descargada. Podés abrir el archivo en Lab → Prioridades del repertorio.');
    } catch (error) {show(error.message);}
  };
  examples.onchange=()=>{
    if (!examples.value) return;
    discardAudio();
    text.value=examples.value; examples.value='';
    text.oninput(); play();
  };
  el('play').onclick=()=>play();
  reviewPlay.onclick=()=>play({inspection:true});
  el('stop').onclick=stop;
  return {enter,leave,suspend,ended,refresh,playbackFailed,get active(){return Boolean(session);}};
}
