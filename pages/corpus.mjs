import {catalogCommit, catalogIndexSha, readVideoManifest, revisions, validDigest} from './repos-train.mjs';

export const corpusNames = {lsat:'LSA-T',lsa64:'LSA64'};
export const PAGE_SIZE = 12;
const splits = ['train','dev','test'];
const normalize = text => String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function filterRows(rows, {query='', split='', signer='', classId='', material=''}={}) {
  const terms = normalize(query.trim()).split(/\s+/).filter(Boolean);
  return rows.filter(row => {
    if ((split && row.split !== split) || (signer && String(row.signer) !== signer)
        || (classId && String(row.class_id) !== classId)) return false;
    if (material === 'points' && !row.points_sha256 && !row.sample) return false;
    if (material === 'video' && !row.source_video_sha256) return false;
    const searchable = normalize([row.id,row.text,row.video_ref].join(' '));
    return terms.every(term => searchable.includes(term));
  });
}

export function prepareCatalog(data, dataset) {
  if (data.dataset !== dataset || data.revision !== revisions[dataset] || !Array.isArray(data.rows)
      || data.catalog_commit!==catalogCommit || data.catalog_index_sha256!==catalogIndexSha) throw Error('El catálogo tiene una revisión incompatible.');
  const rows = new Map();
  for (const row of data.rows) {
    if (!row.id || rows.has(row.id) || !splits.includes(row.split)) throw Error('El catálogo contiene un ID o una partición inválida.');
    rows.set(row.id,{...row,dataset,revision:data.revision,catalog_commit:data.catalog_commit});
  }
  return rows;
}

// Keep quoted commas, double quotes and embedded line breaks in the official CSV.
function csvRecords(text) {
  const records = [];
  let record = [], cell = '', quoted = false;
  text = text.replace(/^\uFEFF/,'');
  for (let i=0; i<text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i+1] === '"') {cell += '"'; i++;}
      else quoted = !quoted;
    } else if (!quoted && ch === ',') {record.push(cell); cell='';}
    else if (!quoted && (ch === '\r' || ch === '\n')) {
      if (ch === '\r' && text[i+1] === '\n') i++;
      record.push(cell);
      if (record.some(Boolean)) records.push(record);
      record=[]; cell='';
    } else cell += ch;
  }
  if (quoted) throw Error('El CSV termina dentro de un campo entre comillas.');
  record.push(cell);
  if (record.some(Boolean)) records.push(record);
  return records;
}

export function readLsatText(text, catalog) {
  const [header = [], ...records] = csvRecords(text);
  const [id,video,label] = ['id','video','label'].map(key => header.indexOf(key));
  if ([id,video,label].includes(-1)) throw Error('El meta.csv de LSA-T requiere las columnas id, video y label.');
  const additions = new Map();
  for (const record of records) {
    const row = catalog.get(record[id]);
    if (!row) continue;
    if (row.video_ref !== record[video] || additions.has(row.id)) throw Error('Grabación incompatible o ID duplicado en el CSV: '+row.id);
    const value = record[label]?.trim();
    if (value) additions.set(row.id,value);
  }
  if (!additions.size) throw Error('El CSV no contiene referencias de este catálogo LSA-T.');
  return additions;
}

export function readCorpusIndex(text) {
  const result = [];
  for (const line of text.replace(/^\uFEFF/,'').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    if (entry.files?.video) {
      const [r] = readVideoManifest(line);
      result.push({dataset:r.dataset,id:r.id,split:r.split,revision:r.revision,text:r.text,signer:r.signer,
        class_id:r.class_id,video_ref:r.video_ref,source_video_sha256:r.files.video.sha256,video_bytes:r.files.video.bytes,video_origin:'cache_manifest'});
    } else if (['lsa-repos-train-pair/1','lsa-repos-train-pair/2'].includes(entry.schema)) {
      const isEffective = entry.schema === 'lsa-repos-train-pair/2';
      if (entry.native_points !== 553 || !validDigest(entry.points_sha256) || !validDigest(entry.source_video_sha256)
          || entry.source_revision !== revisions[entry.dataset] || entry.catalog_commit !== catalogCommit || entry.catalog_index_sha256!==catalogIndexSha
          || !Number.isSafeInteger(entry.frames) || entry.frames < 1) throw Error('Índice H553 incompatible.');
      result.push({dataset:entry.dataset,id:entry.clip_id,split:isEffective ? entry.catalog_split : entry.split,
        local_role:isEffective ? entry.split : undefined,revision:entry.source_revision,class_id:entry.class_id,
        text:entry.text,signer:entry.signer,video_ref:entry.recording,source_video_sha256:entry.source_video_sha256,video_origin:'package_index',
        points_sha256:entry.points_sha256,package_id:entry.package_id,frames:entry.frames,published_spans:entry.published_spans});
    }
  }
  if (!result.length) throw Error('El archivo debe contener un manifiesto de videos o un índice H553 de repos_train.');
  return result;
}

export function videoVariants(row) {
  return row.video_variants ?? (row.source_video_sha256 ? [{sha256:row.source_video_sha256,
    bytes:row.source_video_bytes ?? row.video_bytes,origin:row.video_origin || 'catalog'}] : []);
}
export function mergeIndex(row, entry) {
  if (!row || row.id !== entry.id || row.dataset !== entry.dataset || row.split !== entry.split
      || row.revision !== entry.revision) throw Error('El ID, la revisión o la partición difieren del catálogo: '+entry.id);
  for (const key of ['signer','class_id','video_ref','text']) {
    const a = row[key], b = entry[key];
    if (a != null && a !== '' && b != null && b !== '' && String(a).trim() !== String(b).trim())
      throw Error('El campo '+key+' difiere para '+row.id+'.');
  }
  const variants=[...videoVariants(row)];
  if (!variants.some(v=>v.sha256===entry.source_video_sha256 && v.origin===entry.video_origin)) {
    const same=variants.find(v=>v.sha256===entry.source_video_sha256 && v.bytes!=null);
    variants.push({sha256:entry.source_video_sha256,bytes:entry.video_bytes ?? same?.bytes,origin:entry.video_origin});
  }
  const sources=[...(row.point_sources || [])];
  if (entry.points_sha256 && !sources.some(s=>s.sha256===entry.points_sha256)) {
    sources.push({sha256:entry.points_sha256,video:entry.source_video_sha256,local_role:entry.local_role});
  }
  return {...row,...Object.fromEntries(Object.entries(entry).filter(([,v])=>v != null && v !== '')),
    video_variants:variants,point_sources:sources};
}

export function provenance(row) {
  return {catalog:'GatDeguin/repos_train',catalog_commit:row.catalog_commit,dataset:row.dataset,revision:row.revision,
    id:row.id,split:row.split,signer:row.signer || null,class_id:row.class_id ?? null,text:row.text || null,
    task:row.dataset==='lsa64'?'isolated_sign':'translation',
    target_unit:row.dataset==='lsa64'?'isolated_sign_class':'complete_video_published_text',word_sign_alignment:null,
    source_video_sha256:row.source_video_sha256 || null,video_origin:row.video_origin || null,source_pose_layout:row.dataset==='lsa64'?75:543};
}
