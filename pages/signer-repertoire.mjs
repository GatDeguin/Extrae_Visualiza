import {provenance,videoVariants} from './corpus.mjs';
import {openNativePose} from './corpus-native.mjs';
import {readSequence} from './corpus-sequence.mjs';
import {localDigest} from './local-digest.mjs';
import {catalogCommit,revisions,validDigest} from './repos-train.mjs';
import {decodePackedSequence,PACKED_SEQUENCE_FORMAT,PACKED_SEQUENCE_TYPE} from './packed-sequence.mjs';
import {moneyNotationSignature} from './signer-money.mjs';

// Token positions are only used for the historical isolated-label inspection.
function words(text) {
  const terms=/[+−-]?\d+(?:[.,:/-]\d+)*|[\p{L}\p{M}]+|[\p{N}]+|[\p{S}¿?¡!%‰°/\-]/gu;
  return Array.from(text.matchAll(terms), match=>({
    key:match[0].normalize('NFC').toLocaleLowerCase('es'), start:match.index, end:match.index+match[0].length
  }));
}
export const SIGNER_REFERENCE_SCHEMA='lsa-signer-references/2';
const canonicalText=text=>text.normalize('NFC').trim().replace(/\s+/gu,' ');
const key=text=>{
  const normalized=canonicalText(text).toLocaleLowerCase('es');
  if (!/[\p{L}\p{N}]/u.test(normalized)) return '';
  // A final full stop is optional for a complete spoken sentence. Internal
  // pauses, ellipses, signs, punctuation, accents and number spacing are kept.
  return normalized.replace(/([\p{L}\p{M}\p{N}])\.$/u,'$1');
};
const encoder=new TextEncoder();
export const phraseDigest=text=>localDigest(encoder.encode(key(text)),'SHA-256');
const fitRole = role=>['train','ajuste'].includes(role);

// This released reference awaits signer-track adjudication.
function requiresSignerTrackReview(clipId) {
  return clipId==='noticias-en-lengua-de-senas-argentina-resumen-semanal-07032021_288';
}

function checkedTrackReview(value) {
  const first=value?.first_frame, last=value?.last_frame, other=value?.other_complete_hands_frames;
  if (value?.state!=='pending_track_attribution' || !['left','right'].includes(value.panel)
      || !/^signer_[0-9]+$/u.test(value.track) || !validDigest(value.evidence_sha256)
      || ![first,last,other].every(n=>Number.isSafeInteger(n) && n>=0)
      || first>last || other>last-first+1) throw Error('La revisión de pista del repertorio es inválida.');
  return value;
}

export function eligibleSign(row) {
  if (row.split!=='train' || !row.text?.trim()) return false;
  return row.dataset==='lsat' ? fitRole(row.local_role) :
    row.dataset==='lsa64' && (!row.local_role || fitRole(row.local_role));
}

export function buildSignIndex(entries) {
  // Callers put imported and locally extracted H553 ahead of remote poses.
  const phrases=new Map(), labels=new Map(), money=new Map();
  for (const entry of entries) {
    if (!eligibleSign(entry.row)) continue;
    if (entry.row.dataset==='lsat' && requiresSignerTrackReview(entry.row.id) && !entry.trackReview) continue;
    const bank=entry.row.dataset==='lsat' ? phrases : labels;
    const terms=key(entry.row.text);
    if (!terms || bank.has(terms)) continue;
    bank.set(terms,entry);
    if (bank!==phrases) continue;
    const signature=moneyNotationSignature(terms);
    if (signature) money.set(signature,money.has(signature)?null:entry);
  }
  const maxLabelWords=Math.max(1,...Array.from(labels.keys(),label=>label.split(' ').length));
  return {phrases,labels,money,maxLabelWords};
}

export function matchCompleteUtterance(text,index,kind='all') {
  const full=key(text);
  if (!full) return null;
  const phrase=kind==='label' ? null : index.phrases.get(full) || publishedPhrase(text,index.published);
  if (phrase) return {type:'phrase',text,entry:phrase};
  const label=kind==='phrase' ? null : index.labels.get(full);
  return label ? {type:'label',text,entry:label} : {type:'missing',text};
}

export function availableMoneyNotation(text,index,kind='all') {
  if (kind==='label' || matchCompleteUtterance(text,index,kind)?.entry) return null;
  const suggestion=index.money?.get(moneyNotationSignature(key(text)));
  return suggestion && !suggestion.trackReview ? suggestion : null;
}

const searchTokens=text=>canonicalText(text).toLocaleLowerCase('es')
  .match(/[+−-]?\d+(?:[.,:/-]\d+)*|[\p{L}\p{M}]+|[^\s]/gu) || [];
const searchOrder=new Intl.Collator('es');

export function searchRepertoire(query,index,{kind='all',offset=0,limit=8}={}) {
  const wanted=searchTokens(query);
  const banks=kind==='phrase' ? [index.phrases] : kind==='label' ? [index.labels] : [index.phrases,index.labels];
  const found=banks.flatMap(bank=>[...bank.values()]).filter(({row})=>{
    if (!wanted.length) return true;
    const tokens=searchTokens(row.text);
    return tokens.some((token,start)=>token===wanted[0] && wanted.every((part,n)=>part===tokens[start+n]));
  });
  found.sort((a,b)=>searchOrder.compare(a.row.text,b.row.text));
  const start=Math.min(offset,Math.max(0,Math.ceil(found.length/limit)-1)*limit);
  return {total:found.length,start,entries:found.slice(start,start+limit)};
}

export function availableModalities(text,index) {
  let body=canonicalText(text).replace(/([\p{L}\p{M}\p{N}])\.$/u,'$1');
  if (!key(body) || matchCompleteUtterance(text,index)?.entry) return [];
  let forms=[['¿','?','pregunta'],['¡','!','exclamación']];
  const closing=body.at(-1);
  if (/[!?]/.test(closing)) {
    forms=forms.filter(([,end])=>end===closing);
    body=body.slice(0,-1);
  }
  if (/[¿?¡!]/u.test(body) || !/[\p{L}\p{N}]/u.test(body) || /[.…:;,]$/u.test(body)) return [];
  return forms.flatMap(([begin,end,mode])=>{
    const candidate=begin+body+end, match=matchCompleteUtterance(candidate,index);
    return match?.type==='phrase' ? [{mode,text:match.entry.row.text}] : [];
  });
}

export function matchSigns(text,index) {
  const tokens=words(text), full=key(text);
  const phrase=index.phrases.get(full) || publishedPhrase(text,index.published);
  if (phrase) return [{type:'phrase',text,entry:phrase}];
  const spans=[];
  for (let i=0;i<tokens.length;) {
    let length=Math.min(index.maxLabelWords,tokens.length-i), entry;
    while (length) {
      entry=index.labels.get(tokens.slice(i,i+length).map(t=>t.key).join(' '));
      if (entry) break;
      length--;
    }
    const start=tokens[i].start, end=tokens[i+(length || 1)-1].end;
    if (!entry && spans.at(-1)?.type==='missing') {
      const last=spans.at(-1);
      last.text=text.slice(last.start,end);
    } else {
      spans.push({type:entry?'label':'missing',text:text.slice(start,end),start,entry});
    }
    i+=length || 1;
  }
  return spans;
}

function publishedPhrase(text,entries) {
  if (!text.trim() || !entries?.size) return null;
  const id=entries.get(phraseDigest(text));
  return id && !requiresSignerTrackReview(id)
    ? {byDigest:true,row:{id,text,dataset:'lsat',local_role:'ajuste',split:'train'}} : null;
}

function verifiedFitRole(row,data,published) {
  const hash=phraseDigest(data.text);
  for (const [expected,id] of published) {
    if (id===row.id && expected!==hash) throw Error('El texto difiere de la referencia de ajuste verificada.');
  }
  if (published.get(hash)===row.id) return row.local_role ?? 'ajuste';
  const indexedPair=row.point_sources?.find(source=>source.sha256===data.points_sha256 &&
    source.video===data.source_video_sha256 && fitRole(source.local_role));
  if (row.text && indexedPair) return indexedPair.local_role;
  throw Error('Incorporá primero un índice H553 de ajuste que acredite la referencia y sus huellas.');
}

function requireObservedFrames(data) {
  const {frames}=data;
  let observed=0;
  for (const frame of frames) {
    if (frame.points.some(([, , , ,usable=1])=>usable) && ++observed===2) break;
  }
  if (observed<2) throw Error('El H553 debe tener al menos dos cuadros con puntos observados.');
}

function requirePlayableFrames(row,data) {
  requireObservedFrames(data);
  const {frames}=data;
  const count=row.dataset==='lsat' ? row.catalog_frames : null;
  const original=videoVariants(row).some(v=>v.origin==='catalog' && v.sha256===data.source_video_sha256);
  if (!original || !Number.isSafeInteger(count) || count<2) return;
  const step=frames[1].index-frames[0].index;
  const last=frames.at(-1).index;
  if (last>=count || last+step<count || frames.some((frame,offset)=>frame.index!==offset*step))
    throw Error('El H553 debe cubrir la referencia completa con su cadencia de extracción.');
}

export function createRepertoire(catalog, localStudio) {
  const imported=new Map(), local=[], editorial=[], published=new Map();
  let warning='', smallTranscription=false;
  async function load(signal) {
    await catalog.bank('lsa64');
    signal.throwIfAborted();
    const warnings=[];
    if (!published.size) {
      try {
        const response=await fetch(new URL('./datasets/signer-lsat.json',import.meta.url),{signal});
        if (!response.ok) throw Error();
        const table=await response.json();
        if (table.schema!==SIGNER_REFERENCE_SCHEMA || table.revision!==revisions.lsat ||
            table.catalog_commit!==catalogCommit || !validDigest(table.fit_index_sha256) ||
            !Array.isArray(table.references)) throw Error();
        const staged=new Map();
        for (const row of table.references) {
          if (!Array.isArray(row) || row.length!==2 || !validDigest(row[0]) ||
              typeof row[1]!=='string' || !/^[a-z0-9_-]+$/u.test(row[1]) || staged.has(row[0])) throw Error();
          staged.set(row[0],row[1]);
        }
        for (const [hash,id] of staged) if (!requiresSignerTrackReview(id)) published.set(hash,id);
      } catch(error) {
        if (signal.aborted) throw error;
        warnings.push('No se pudo cargar el índice de frases completas.');
      }
    }
    if (localStudio) {
      smallTranscription=false;
      try {
        const response=await fetch('/api/library',{signal});
        if (!response.ok) throw Error();
        const {packages,editorial_references=[],small_transcription}=await response.json();
        const staged=[];
        for (const card of packages) {
          const info=card.library, dataset=({'LSA-T':'lsat',LSA64:'lsa64'})[info?.corpus];
          if (!dataset || info.official_split!=='train' || !info.text) continue;
          const base=(await catalog.bank(dataset)).get(info.clip_id);
          if (!base || base.split!==info.official_split || base.text && base.text!==info.text) continue;
          const row={...base,text:info.text,local_role:info.local_role};
          if (eligibleSign(row)) staged.push({row,packageId:card.id});
        }
        const sealed=[];
        if (editorial_references.length) {
          const rows=await catalog.bank('lsat');
          for (const card of editorial_references) {
            const base=rows.get(card.clip_id);
            if (base?.split!=='train' || base.source_video_sha256!==card.source_video_sha256 ||
                !validDigest(card.points_sha256) || !validDigest(card.tensor_index_sha256) ||
                typeof card.id!=='string' || !card.id || typeof card.text!=='string' || !card.text.trim() ||
                base.text && base.text!==card.text || !Number.isSafeInteger(card.frames) || card.frames<2) continue;
            const points={sha256:card.points_sha256,video:card.source_video_sha256,local_role:'ajuste'};
            const trackReview=Object.hasOwn(card,'track_review') ? checkedTrackReview(card.track_review) : null;
            sealed.push({row:{...base,text:card.text,local_role:'ajuste',point_sources:[points]},
              packageId:card.id,editorial:{points,tensor:card.tensor_index_sha256,frames:card.frames},trackReview});
          }
        }
        signal.throwIfAborted();
        local.splice(0,local.length,...staged);
        editorial.splice(0,editorial.length,...sealed);
        smallTranscription=small_transcription===true;
      } catch (error) {
        if (signal.aborted) throw error;
        warnings.push('La biblioteca de la PC no está disponible.');
      }
    }
    signal.throwIfAborted();
    warning=warnings.join(' ');
  }
  function index() {
    const native=[];
    for (const dataset of ['lsa64','lsat']) {
      for (const row of catalog.loaded(dataset)?.values() || []) {
        if (row.pose_url && eligibleSign(row)) native.push({row});
        else if (dataset==='lsat' && row.text && published.get(phraseDigest(row.text))===row.id)
          native.push({row:{...row,local_role:'ajuste'}});
      }
    }
    // A common greeting is directly selectable before attaching the corpus annotations.
    const example=publishedPhrase('¡Muchas gracias!',published);
    const pendingClips=new Map(editorial.filter(entry=>entry.trackReview).map(entry=>[entry.row.id,entry]));
    const imports=[...imported.values()].map(entry=>pendingClips.get(entry.row.id) ?? entry);
    const result=buildSignIndex([...imports,...editorial,...local,...native,...(example?[example]:[])]);
    result.published=published;
    result.phraseCount=new Set([...published.keys(),...Array.from(result.phrases.keys(),phraseDigest)]).size;
    result.editorialCount=editorial.length;
    return result;
  }
  async function addFile(file,signal) {
    const raw=JSON.parse(await file.text());
    if (raw.schema!=='lsa-pages-sequence/1' || !['lsa64','lsat'].includes(raw.dataset))
      throw Error('Elegí una secuencia H553 exportada de LSA64 o LSA-T con su referencia.');
    if (raw.dataset==='lsat' && requiresSignerTrackReview(raw.id) &&
        !editorial.some(entry=>entry.row.id===raw.id && entry.trackReview))
      throw Error('La atribución de esta referencia está pendiente. Abrila para revisión desde el Estudio.');
    const row=(await catalog.bank(raw.dataset)).get(raw.id);
    const data=readSequence(raw,row);
    if (row.split!=='train') throw Error('Se requiere una referencia de Train.');
    if (row.local_role && raw.local_role && row.local_role!==raw.local_role &&
        !(fitRole(row.local_role) && fitRole(raw.local_role)))
      throw Error('La partición local difiere del índice.');
    if (raw.dataset==='lsat' && [row.local_role,raw.local_role].some(role=>role!=null && !fitRole(role)))
      throw Error('La partición local debe pertenecer al ajuste.');
    const role=raw.dataset==='lsat' ? verifiedFitRole(row,data,published) : data.local_role;
    const reference={...row,text:data.text,local_role:role};
    if (!eligibleSign(reference)) throw Error('Se requiere una referencia de Train. En LSA-T también debe pertenecer al ajuste local.');
    requirePlayableFrames(row,data);
    signal.throwIfAborted();
    imported.set(reference.dataset+'/'+reference.id,{row:reference,data});
    return data.text;
  }
  async function open(entry,signal,{inspection=false}={}) {
    const {packageId,editorial:sealedReference}=entry;
    let row=entry.row;
    if ((entry.trackReview && !inspection) ||
        (row.dataset==='lsat' && requiresSignerTrackReview(row.id) && !(editorial.includes(entry) && entry.trackReview)))
      throw Error('La atribución a una pista está pendiente. Abrí la referencia para revisión.');
    if (entry.byDigest) {
      const source=(await catalog.bank('lsat')).get(row.id);
      signal.throwIfAborted();
      if (!source?.pose_url || source.split!=='train' || published.get(phraseDigest(row.text))!==source.id)
        throw Error('La referencia no coincide con el catálogo de ajuste.');
      row={...source,text:row.text,local_role:'ajuste'};
    }
    let data=entry.data;
    if (packageId) {
      const route=sealedReference ? '/api/signer-reference' : '/api/web-sequence';
      const query=new URLSearchParams({id:packageId});
      if (sealedReference) query.set('format',PACKED_SEQUENCE_FORMAT);
      if (sealedReference && entry.trackReview) query.set('purpose','inspection');
      const response=await fetch(route+'?'+query,{signal});
      if (!response.ok) throw Error('No se pudo abrir el H553 local de '+row.id+'.');
      const contentType=response.headers?.get('Content-Type')?.split(';',1)[0];
      const raw=sealedReference && contentType===PACKED_SEQUENCE_TYPE
        ? decodePackedSequence(await response.arrayBuffer()) : await response.json();
      if (raw.package_id!==packageId || row.local_role && row.local_role!==raw.local_role)
        throw Error('El paquete o la partición local cambió desde que se abrió la biblioteca.');
      if (sealedReference && (raw.points_sha256!==sealedReference.points.sha256 || raw.source_video_sha256!==sealedReference.points.video ||
          raw.tensor_index_sha256!==sealedReference.tensor || raw.frames?.length!==sealedReference.frames || raw.text!==row.text ||
          raw.word_sign_alignment!==null))
        throw Error('La referencia editorial difiere del repertorio verificado.');
      if (entry.trackReview) {
        const returned=checkedTrackReview(raw.track_review);
        if (Object.keys(entry.trackReview).some(key=>entry.trackReview[key]!==returned[key]))
          throw Error('El informe de pista difiere del repertorio verificado.');
      } else if (sealedReference && Object.hasOwn(raw,'track_review')) {
        throw Error('El estado de revisión cambió. Volvé a abrir el repertorio.');
      }
      data=readSequence(raw,row);
      if (sealedReference) requireObservedFrames(data);
    }
    if (data) return {data,source:{...provenance(row),local_role:row.local_role ?? null,package_id:data.package_id,
      ...(sealedReference ? {reference_kind:entry.trackReview?'track_review':'local_editorial'} : {}),
      points_sha256:data.points_sha256,source_video_sha256:data.source_video_sha256,native_points:553,source_format:'lsa-pages-sequence/1'}};
    try {data=await openNativePose(row,signal);}
    catch(error) {
      if (error instanceof TypeError && !signal.aborted)
        throw Error('Para cargar la pose de origen, conectate a Internet o agregá un H553 local de la referencia.');
      throw error;
    }
    return {data,source:{...provenance(row),source_video_sha256:null,source_pose_url:row.pose_url,
      pose_git_sha1:row.pose_git_sha1 ?? null,source_format:row.dataset==='lsa64'?'npy':'pose-format/0.2',
      native_points:row.dataset==='lsa64'?75:543,clock:'nominal_fps'}};
  }
  return {load,index,addFile,open,get warning(){return warning;},get smallTranscription(){return smallTranscription;}};
}
