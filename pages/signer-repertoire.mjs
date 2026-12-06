import {provenance,videoVariants} from './corpus.mjs';
import {openNativePose} from './corpus-native.mjs';
import {readSequence} from './corpus-sequence.mjs';
import {localDigest} from './local-digest.mjs';
import {catalogCommit,revisions,validDigest} from './repos-train.mjs';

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

export function eligibleSign(row) {
  if (row.split!=='train' || !row.text?.trim()) return false;
  return row.dataset==='lsat' ? fitRole(row.local_role) :
    row.dataset==='lsa64' && (!row.local_role || fitRole(row.local_role));
}

export function buildSignIndex(entries) {
  // Callers put imported and locally extracted H553 ahead of remote poses.
  const phrases=new Map(), labels=new Map();
  for (const entry of entries) {
    if (!eligibleSign(entry.row)) continue;
    const bank=entry.row.dataset==='lsat' ? phrases : labels;
    const terms=key(entry.row.text);
    if (terms && !bank.has(terms)) bank.set(terms,entry);
  }
  const maxLabelWords=Math.max(1,...Array.from(labels.keys(),label=>label.split(' ').length));
  return {phrases,labels,maxLabelWords};
}

export function matchCompleteUtterance(text,index) {
  const full=key(text);
  if (!full) return null;
  const phrase=index.phrases.get(full) || publishedPhrase(text,index.published);
  if (phrase) return {type:'phrase',text,entry:phrase};
  const label=index.labels.get(full);
  return label ? {type:'label',text,entry:label} : {type:'missing',text};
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
  return id ? {byDigest:true,row:{id,text,dataset:'lsat',local_role:'ajuste',split:'train'}} : null;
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

function requirePlayableFrames(row,data) {
  const {frames}=data;
  let observed=0;
  for (const frame of frames) {
    if (frame.points.some(([, , , ,usable=1])=>usable) && ++observed===2) break;
  }
  if (observed<2) throw Error('El H553 debe tener al menos dos cuadros con puntos observados.');
  const count=row.dataset==='lsat' ? row.catalog_frames : null;
  const original=videoVariants(row).some(v=>v.origin==='catalog' && v.sha256===data.source_video_sha256);
  if (!original || !Number.isSafeInteger(count) || count<2) return;
  const step=frames[1].index-frames[0].index;
  const last=frames.at(-1).index;
  if (last>=count || last+step<count || frames.some((frame,offset)=>frame.index!==offset*step))
    throw Error('El H553 debe cubrir la referencia completa con su cadencia de extracción.');
}

export function createRepertoire(catalog, localStudio) {
  const imported=new Map(), local=[], published=new Map();
  let warning='';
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
        for (const [hash,id] of staged) published.set(hash,id);
      } catch(error) {
        if (signal.aborted) throw error;
        warnings.push('No se pudo cargar el índice de frases completas.');
      }
    }
    if (localStudio) {
      try {
        const response=await fetch('/api/library',{signal});
        if (!response.ok) throw Error();
        const {packages}=await response.json();
        const staged=[];
        for (const card of packages) {
          const info=card.library, dataset=({'LSA-T':'lsat',LSA64:'lsa64'})[info?.corpus];
          if (!dataset || info.official_split!=='train' || !info.text) continue;
          const base=(await catalog.bank(dataset)).get(info.clip_id);
          if (!base || base.split!==info.official_split || base.text && base.text!==info.text) continue;
          const row={...base,text:info.text,local_role:info.local_role};
          if (eligibleSign(row)) staged.push({row,packageId:card.id});
        }
        signal.throwIfAborted();
        local.splice(0,local.length,...staged);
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
    const result=buildSignIndex([...imported.values(),...local,...native,...(example?[example]:[])]);
    result.published=published;
    result.phraseCount=new Set([...published.keys(),...Array.from(result.phrases.keys(),phraseDigest)]).size;
    return result;
  }
  async function addFile(file,signal) {
    const raw=JSON.parse(await file.text());
    if (raw.schema!=='lsa-pages-sequence/1' || !['lsa64','lsat'].includes(raw.dataset))
      throw Error('Elegí una secuencia H553 exportada de LSA64 o LSA-T con su referencia.');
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
  async function open(entry,signal) {
    const {packageId}=entry;
    let row=entry.row;
    if (entry.byDigest) {
      const source=(await catalog.bank('lsat')).get(row.id);
      signal.throwIfAborted();
      if (!source?.pose_url || source.split!=='train' || published.get(phraseDigest(row.text))!==source.id)
        throw Error('La referencia no coincide con el catálogo de ajuste.');
      row={...source,text:row.text,local_role:'ajuste'};
    }
    let data=entry.data;
    if (packageId) {
      const response=await fetch('/api/web-sequence?id='+encodeURIComponent(packageId),{signal});
      if (!response.ok) throw Error('No se pudo abrir el H553 local de '+row.id+'.');
      const raw=await response.json();
      if (raw.package_id!==packageId || row.local_role && row.local_role!==raw.local_role)
        throw Error('El paquete o la partición local cambió desde que se abrió la biblioteca.');
      data=readSequence(raw,row);
    }
    if (data) return {data,source:{...provenance(row),local_role:row.local_role ?? null,package_id:data.package_id,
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
  return {load,index,addFile,open,get warning(){return warning;}};
}
