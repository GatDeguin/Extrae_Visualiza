import {phraseDigest} from './signer-repertoire.mjs';
import {localDigest} from './local-digest.mjs';
import {catalogCommit,catalogIndexSha,validDigest} from './repos-train.mjs';

const SCHEMA='lsa-repertoire-request/1';
const encoder=new TextEncoder();
const digest=value=>localDigest(encoder.encode(JSON.stringify(value)),'SHA-256');
const validCount=value=>Number.isSafeInteger(value) && value>=0;
export const MAX_REQUEST_BYTES=65536;
export const MAX_SOURCE_INDEX_BYTES=8*1024*1024;

export function readRepertoireSources(index) {
  if (!Array.isArray(index?.content) || index.content.length!==7) throw Error('Elegí un índice de fuentes del Lab.');
  const [schema,commit,catalogSha,eligibleSha,annotationsSha,cacheSha,rows]=index.content;
  if (schema!=='lsa-repertoire-sources/1' || commit!==catalogCommit || catalogSha!==catalogIndexSha
      || ![eligibleSha,annotationsSha,cacheSha].every(validDigest) || !Array.isArray(rows) || !rows.length
      || index.sha256!==digest(index.content)) throw Error('El índice no coincide con el catálogo o la huella del Lab.');
  const byQuery=new Map(), seen=new Set();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length!==5) throw Error('Fuente de ajuste inválida.');
    const [id,text,recording,videoSha,bytes]=row;
    if (typeof id!=='string' || !/^[a-z0-9_-]+$/u.test(id) || seen.has(id)
        || typeof text!=='string' || !/[\p{L}\p{N}]/u.test(text)
        || typeof recording!=='string' || !recording || !validDigest(videoSha) || !validCount(bytes) || bytes===0)
      throw Error('La fuente no conserva su referencia, grabación y huella de video.');
    const key=phraseDigest(text);
    const sources=byQuery.get(key) ?? [];
    sources.push({id,text,recording,video_sha256:videoSha,video_bytes:bytes});
    byQuery.set(key,sources);
    seen.add(id);
  }
  return {sha256:index.sha256,count:seen.size,eligibleSha,annotationsSha,byQuery};
}

function seal(record) {
  const {text,query_sha256,scope,phrases,labels,nonce}=record;
  return digest([SCHEMA,text,query_sha256,scope,phrases,labels,nonce]);
}

export function readRepertoireRequest(record) {
  if (record?.schema!==SCHEMA || typeof record.text!=='string' || !/[\p{L}\p{N}]/u.test(record.text)
      || record.text!==record.text.trim().normalize('NFC') || encoder.encode(record.text).length>8192
      || record.query_sha256!==phraseDigest(record.text) || !['estudio','estatico'].includes(record.scope)
      || !validCount(record.phrases) || !validCount(record.labels) || typeof record.nonce!=='string'
      || !/^[0-9a-f]{32}$/u.test(record.nonce) || record.id!==seal(record)) {
    throw Error('El archivo no es una consulta íntegra de Español a LSA.');
  }
  const {schema,id,text,query_sha256,scope,phrases,labels,nonce}=record;
  return {schema,id,text,query_sha256,scope,phrases,labels,nonce};
}

export function makeRepertoireRequest(text,{scope,phrases,labels}) {
  text=text.trim().normalize('NFC');
  const nonce=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
  const record={schema:SCHEMA,text,query_sha256:phraseDigest(text),scope,phrases,labels,nonce};
  return readRepertoireRequest({...record,id:seal(record)});
}

export function repertoirePriorities(requests,sourceIndex) {
  const groups=new Map(), seen=new Set();
  for (const input of requests) {
    const request=readRepertoireRequest(input);
    if (seen.has(request.id)) continue;
    seen.add(request.id);
    let group=groups.get(request.query_sha256);
    if (!group) {
      group={query_sha256:request.query_sha256,texts:new Set(),records:[]};
      groups.set(request.query_sha256,group);
    }
    group.texts.add(request.text);
    group.records.push({id:request.id,scope:request.scope,phrases:request.phrases,labels:request.labels});
  }
  const ordered=[...groups.values()].sort((a,b)=>b.records.length-a.records.length || a.query_sha256.localeCompare(b.query_sha256));
  return {schema:'lsa-repertoire-priorities/1',records:seen.size,
    ...(sourceIndex ? {source_index_sha256:sourceIndex.sha256} : {}),
    queries:ordered.map(group=>({...group,texts:[...group.texts],
      ...(sourceIndex ? {sources:sourceIndex.byQuery.get(group.query_sha256) ?? []} : {})}))};
}

export function downloadRepertoireFile(record,name) {
  const link=document.createElement('a');
  const url=URL.createObjectURL(new Blob([JSON.stringify(record,null,2)+'\n'],{type:'application/json'}));
  link.href=url;
  link.download=name;
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),10000);
}
