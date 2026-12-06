export const catalogCommit='0f28c0ed9c9950a843aba86506b3fa9c7ea7a520';
export const catalogIndexSha='4c27aa9d0950aebbe1e04c1f263cc4dc591686301aff559181281fe6f7c0e606';
export const revisions={lsa64:'3d96957e4931dede612558a0712c47e7f507357a',lsat:'2d50746aac2d6640a5d955e26264424b93401a28'};
export const validDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export async function digestBytes(bytes,algorithm='SHA-256') {
  if (!globalThis.crypto?.subtle) {
    const {localDigest}=await import('./local-digest.mjs');
    return localDigest(bytes,algorithm);
  }
  const digest = await crypto.subtle.digest(algorithm,bytes);
  return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
}
export function readVideoManifest(text) {
  const rows=[];
  for(const line of text.split(/\r?\n/).filter(l=>l.trim())) {
    const row=JSON.parse(line),file=row.files?.video;
    if(!file)continue;
    if(!Object.hasOwn(revisions,row.dataset)||row.revision!==revisions[row.dataset]||!['train','dev','test'].includes(row.split)||
      typeof row.id!=='string'||!row.id.length||!Number.isSafeInteger(file.bytes)||file.bytes<=0||!/^[0-9a-f]{64}$/.test(file.sha256))
      throw Error('Hay un registro de video incompatible en el manifiesto.');
    if(row.dataset==='lsa64'){
      const signer=Number(row.signer);
      if(!Number.isInteger(signer)||signer<1||signer>10||row.split!==(signer<=6?'train':signer<=8?'dev':'test'))throw Error('La partición de LSA64 difiere del catálogo.');
    }
    rows.push(row);
  }
  if(!rows.length)throw Error('Este manifiesto no contiene videos. Elegí una selección con kind video o both.');
  return rows;
}
export async function matchVideo(rows,file) {
  const eligible=rows.filter(row=>row.files.video.bytes===file.size);
  if(!eligible.length)throw Error('El tamaño no coincide con ningún video del manifiesto.');
  const bytes=await file.arrayBuffer();
  const digest=await digestBytes(bytes);
  const matches=eligible.filter(row=>row.files.video.sha256===digest);
  if(matches.length!==1)throw Error(matches.length?'El mismo video figura varias veces en el manifiesto.':'La huella SHA-256 no coincide.');
  const r=matches[0];
  return {catalog:'GatDeguin/repos_train',catalog_commit:catalogCommit,dataset:r.dataset,revision:r.revision,
    split:r.split,id:r.id,signer:r.signer??null,text:r.text??null,source_video_sha256:digest,target_unit:'clip',
    source_pose_layout:r.dataset==='lsa64'?75:543,extracted_points:553};
}
