import {corpusNames,filterRows,mergeIndex,PAGE_SIZE,prepareCatalog,provenance,readCorpusIndex,readLsatText,videoVariants} from './corpus.mjs';
import {openNativePose} from './corpus-native.mjs';
import {digestBytes} from './repos-train.mjs';
import {readSequence} from './corpus-sequence.mjs';

export function setupCorpus({openVideo,openSequence,sourceVersion,refreshReference}) {
  const el=id=>document.getElementById(id);
  const panel=el('corpus-panel'), corpus=el('corpus'), query=el('corpus-query'), split=el('corpus-split');
  const signer=el('corpus-signer'), classId=el('corpus-class'), material=el('corpus-material');
  const banks=new Map(), loads=new Map(), imported=new Map();
  let selected='', page=0, filtered=[], loadRequest=0, fileRequest=0, importQueue=Promise.resolve();
  let nativeRequest=null;
  const status=el('corpus-file-status'), importStatus=el('hub-status');
  const selectedRow=()=>banks.get(corpus.value)?.get(selected);
  async function bank(dataset) {
    if (!banks.has(dataset) && !loads.has(dataset)) {
      const promise=(async()=>{
        const response=await fetch(new URL('./datasets/'+dataset+'.json',import.meta.url));
        if (!response.ok) throw Error('No se pudo cargar el catálogo '+corpusNames[dataset]+'.');
        banks.set(dataset,prepareCatalog(await response.json(),dataset));
      })().finally(()=>loads.delete(dataset));
      loads.set(dataset,promise);
    }
    await loads.get(dataset);
    return banks.get(dataset);
  }
  function updateUrl() {
    const url=new URL(location.href);
    url.searchParams.set('dataset',corpus.value);
    if (selected) url.searchParams.set('id',selected); else url.searchParams.delete('id');
    history.replaceState(null,'',url);
  }
  function resetFacets() {
    const isolated=corpus.value==='lsa64';
    el('class-filter').hidden=el('signer-filter').hidden=!isolated;
    signer.replaceChildren(new Option('Todos','')); classId.replaceChildren(new Option('Todas',''));
    if (isolated) {
      const rows=[...banks.get('lsa64').values()];
      const classes=new Map(rows.map(row=>[Number(row.class_id),row.text]));
      for (const [code,name] of [...classes].sort((a,b)=>a[0]-b[0])) classId.add(new Option(code+' · '+name,code));
      for (const n of [...new Set(rows.map(r=>Number(r.signer)))].sort((a,b)=>a-b)) signer.add(new Option(n,n));
    }
  }
  function showCard() {
    const row=selectedRow();
    el('corpus-card').hidden=!row;
    if (!row) return;
    const isolated=row.dataset==='lsa64';
    el('corpus-title').textContent=isolated ? 'Clase '+row.class_id+' · '+row.text : 'Fragmento de LSA-T';
    el('corpus-id').textContent=row.id;
    const meta=[row.split,isolated ? 'Participante '+row.signer : row.video_ref,
      isolated && row.repetition ? 'Repetición '+row.repetition : null,
      row.local_role && 'Partición local '+row.local_role];
    if (row.start != null && row.end != null) meta.push(row.start+'–'+row.end+' s en la grabación');
    el('corpus-meta').textContent=meta.filter(Boolean).join(' · ');
    el('corpus-text').textContent=isolated ? 'La etiqueta corresponde a la seña completa.' :
      row.text ? 'Subtítulo del fragmento · '+row.text : 'Incorporá el meta.csv de LSA-T o un índice con el subtítulo para leer la referencia.';
    el('corpus-availability').textContent=(row.points_sha256 ? 'H553 indexado. Abrí su secuencia JSON local. ' :
      'Para ver puntos, abrí una secuencia H553 local. ')+(row.source_video_sha256 ?
      'El video local se coteja por SHA-256.' : 'Para asociar un video, incorporá primero su manifiesto de repos_train.');
    el('corpus-video').disabled=!row.source_video_sha256;
    el('corpus-native').disabled=!row.pose_url;
    el('corpus-native').textContent='Ver pose original · '+(isolated?75:543)+' puntos';
    const links=el('corpus-links'); links.replaceChildren();
    const urls=[[row.video_url || row.video_archive || (isolated && 'https://facundoq.github.io/datasets/lsa64/'),'Fuente del video'],
      [row.pose_url,'Pose original · '+(isolated?75:543)+' puntos']];
    for (const [url,title] of urls) {
      if (!url || !/^https:\/\//i.test(url)) continue;
      const a=document.createElement('a'); a.href=url; a.textContent=title;
      if (links.childNodes.length) links.append(' · ');
      links.append(a);
    }
  }
  function render() {
    const dataset=banks.get(corpus.value);
    if (!dataset) return;
    filtered=filterRows([...dataset.values()],{query:query.value,split:split.value,signer:signer.value,
      classId:classId.value,material:material.value});
    const total=Math.ceil(filtered.length/PAGE_SIZE);
    page=Math.max(0,Math.min(page,total-1));
    const visible=filtered.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE);
    if (!visible.some(r=>r.id===selected)) {
      selected=visible[0]?.id || ''; fileRequest++; status.textContent='';
    }
    const list=el('corpus-rows'); list.replaceChildren();
    el('corpus-count').textContent=filtered.length+' de '+dataset.size+' referencias';
    for (const row of visible) {
      const item=document.createElement('li'), button=document.createElement('button'), extra=document.createElement('small');
      button.type='button'; button.setAttribute('aria-pressed',String(row.id===selected));
      button.textContent=row.dataset==='lsa64' ? row.id+' · '+row.text : row.id;
      extra.textContent=row.split; button.append(extra);
      button.onclick=()=>{selected=row.id; fileRequest++; status.textContent=''; render(); updateUrl();};
      item.append(button); list.append(item);
    }
    el('corpus-page').textContent=total ? 'Página '+(page+1)+' de '+total : 'Sin coincidencias';
    el('corpus-prev').disabled=page===0;
    el('corpus-next').disabled=page+1>=total;
    showCard();
  }
  async function load(id) {
    const version=++loadRequest, dataset=corpus.value;
    fileRequest++; selected=''; page=0; status.textContent=''; el('corpus-card').hidden=true;
    el('corpus-rows').replaceChildren(); el('corpus-count').textContent='Cargando '+corpusNames[dataset]+'…';
    try {
      const contents=await bank(dataset);
      if (version!==loadRequest) return;
      resetFacets();
      if (id && contents.has(id)) {
        selected=id; page=Math.floor([...contents.keys()].indexOf(id)/PAGE_SIZE);
      }
      render();
      if (id && !contents.has(id)) el('corpus-count').textContent+=' · El ID del enlace no figura en el catálogo.';
    } catch(error) {if (version===loadRequest) el('corpus-count').textContent=error.message;}
  }
  function clearFilters() {query.value=split.value=signer.value=classId.value=material.value='';}
  const params=new URLSearchParams(location.search), initial=params.get('dataset');
  if (Object.hasOwn(corpusNames,initial)) {corpus.value=initial; panel.open=true;}
  let linkId=Object.hasOwn(corpusNames,initial) ? params.get('id') : null;
  function openPanel() {
    if (!panel.open || banks.has(corpus.value) || loads.has(corpus.value)) return;
    load(linkId); linkId=null;
  }
  panel.addEventListener('toggle',openPanel); openPanel();
  corpus.onchange=()=>{clearFilters(); load().then(updateUrl);};
  for (const filter of [query,split,signer,classId,material]) filter.addEventListener(filter===query?'input':'change',()=>{
    page=0; render(); updateUrl();
  });
  el('corpus-prev').onclick=()=>{page--; render(); updateUrl();};
  el('corpus-next').onclick=()=>{page++; render(); updateUrl();};

  function handleFile(input,fn) {
    input.onchange=async()=>{
      const file=input.files[0], row=selectedRow(), req=++fileRequest, began=sourceVersion();
      input.value='';
      if (!file || !row) return;
      const current=()=>req===fileRequest && began===sourceVersion();
      status.textContent='Leyendo '+file.name+'…';
      try {await fn(file,row,current);}
      catch(e) {if(current()) status.textContent=e.message;}
    };
  }
  function focusViewer() {panel.open=false; el('active-viewer').focus();}
  el('corpus-native').onclick=async()=>{
    const row=selectedRow(), req=++fileRequest, began=sourceVersion();
    if (!row?.pose_url) return;
    nativeRequest?.abort();
    const control=new AbortController(); nativeRequest=control;
    const current=()=>req===fileRequest && began===sourceVersion();
    try {
      status.textContent='Descargando la pose de la fuente original…';
      const data=await openNativePose(row,control.signal);
      if (!current()) return;
      const source={...provenance(row),source_video_sha256:null,source_pose_url:row.pose_url,
        pose_git_sha1:row.pose_git_sha1 ?? null,source_format:row.dataset==='lsa64'?'npy':'pose-format/0.2',
        native_points:row.dataset==='lsa64'?75:543,clock:'nominal_fps'};
      status.textContent=data.frames.length+' cuadros de la pose original.';
      openSequence(data,source); focusViewer();
    } catch(e) {if(current()) status.textContent='No se pudo abrir la pose original. '+e.message;}
    finally {if (nativeRequest===control) nativeRequest=null;}
  };
  function openFileSequence(data,row,current) {
    const seq=readSequence(data,row);
    if (!current()) return;
    const source={...(row ? provenance(row) : {dataset:null,id:seq.browser ? seq.name : data.id}), points_sha256:seq.points_sha256,
      source_video_sha256:seq.source_video_sha256,video_origin:row ?
        videoVariants(row).find(v=>v.sha256===seq.source_video_sha256)?.origin || 'sequence_metadata' : seq.browser ? 'browser' : 'studio',
      text:seq.text,local_role:seq.local_role || null,native_points:553,source_format:data.schema};
    status.textContent='Secuencia abierta · '+seq.frames.length+' cuadros';
    openSequence(seq,source); focusViewer();
  }
  handleFile(el('corpus-sequence'),async(file,row,current)=>openFileSequence(JSON.parse(await file.text()),row,current));
  el('open-sequence').disabled=false;
  el('open-sequence').onclick=()=>el('sequence-file').click();
  el('sequence-file').onchange=async event=>{
    const input=event.target,file=input.files[0],req=++fileRequest,began=sourceVersion();
    input.value=''; if (!file) return;
    const current=()=>req===fileRequest && began===sourceVersion();
    try {
      const data=JSON.parse(await file.text());
      const row=data.schema==='lsa-pages-sequence/1' && Object.hasOwn(corpusNames,data.dataset) ?
        (await bank(data.dataset)).get(data.id) : null;
      openFileSequence(data,row,current);
    } catch (error) {if(current()) el('status').textContent=error.message;}
  };
  async function verifiedVideo(file,rows) {
    const eligible=rows.flatMap(row=>videoVariants(row).filter(v=>v.bytes==null || v.bytes===file.size).map(v=>({row,variant:v})));
    if (!eligible.length) throw Error('El tamaño del video difiere del manifiesto.');
    const hash=await digestBytes(await file.arrayBuffer());
    const hits=[...new Map(eligible.filter(h=>h.variant.sha256===hash).map(h=>[h.row.dataset+'/'+h.row.id,h])).values()];
    if (hits.length!==1) throw Error(hits.length ? 'Esta huella aparece en varios registros. Elegí un ID del catálogo.' : 'La huella SHA-256 del video no coincide.');
    return {...hits[0].row,source_video_sha256:hash,video_origin:hits[0].variant.origin};
  }
  handleFile(el('corpus-video'),async(file,row,current)=>{
    const hit=await verifiedVideo(file,[row]);
    if (!current()) return;
    status.textContent='Video cotejado · SHA-256 verificado';
    openVideo(file,{...provenance(hit),local_role:hit.local_role || null,extracted_points:553}); focusViewer();
  });
  function importFiles(input,apply) {
    input.onchange=()=>{
      const files=[...input.files]; input.value='';
      if (!files.length) return;
      importQueue=importQueue.then(async()=>{
        const messages=[];
        for (const file of files) {
          try {messages.push(await apply(await file.text()));}
          catch(e) {messages.push(file.name+' · '+e.message);}
        }
        importStatus.textContent=messages.join(' '); render();
        refreshReference((dataset,id)=>banks.get(dataset)?.get(id));
      });
    };
  }
  importFiles(el('corpus-csv'),async text=>{
    const ds=await bank('lsat'), additions=readLsatText(text,ds);
    for (const [id,value] of additions) ds.set(id,{...ds.get(id),text:value});
    return additions.size+' subtítulos de LSA-T vinculados por ID y grabación.';
  });
  importFiles(el('hub-manifest'),async text=>{
    const entries=readCorpusIndex(text), staged=new Map();
    for (const entry of entries) {
      const ds=await bank(entry.dataset), key=entry.dataset+'/'+entry.id;
      staged.set(key,mergeIndex(staged.get(key) || ds.get(entry.id),entry));
    }
    for (const [key,row] of staged) {banks.get(row.dataset).set(row.id,row); imported.set(key,row);}
    el('hub-video').disabled=![...imported.values()].some(r=>r.source_video_sha256);
    return staged.size+' referencias locales vinculadas.';
  });
  el('hub-video').onchange=async e=>{
    const file=e.target.files[0], req=++fileRequest, began=sourceVersion();
    e.target.value=''; if(!file) return;
    const current=()=>req===fileRequest && began===sourceVersion();
    try {
      const hit=await verifiedVideo(file,[...imported.values()]);
      if (!current()) return;
      corpus.value=hit.dataset; clearFilters(); await load(hit.id);
      if (sourceVersion()!==began || selected!==hit.id || corpus.value!==hit.dataset) return;
      updateUrl(); importStatus.textContent=hit.id+' · SHA-256 verificado';
      openVideo(file,{...provenance(hit),local_role:hit.local_role || null,extracted_points:553}); focusViewer();
    } catch(e) {if(current()) importStatus.textContent=e.message;}
  };
  return {bank, loaded:dataset=>banks.get(dataset)};
}
