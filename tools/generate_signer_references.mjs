// node tools/generate_signer_references.mjs path/to/lsat-local-train.jsonl
// Publish only exact text fingerprints and catalog IDs from verified fit pairs.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {phraseDigest} from '../pages/signer-repertoire.mjs';
import {catalogCommit,revisions} from '../pages/repos-train.mjs';

const source=process.argv[2];
if (!source) throw Error('Indicá el índice JSONL de ajuste de LSA-T.');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const index=readFileSync(source);
const catalog=JSON.parse(readFileSync(new URL('../pages/datasets/lsat.json',import.meta.url)));
assert.equal(catalog.catalog_commit,catalogCommit);
const native=new Map(catalog.rows.map(row=>[row.id,row]));
const references=new Map();
for(const line of index.toString('utf8').trim().split(/\r?\n/)){
  const r=JSON.parse(line),entry=native.get(r.clip_id);
  assert.equal(r.dataset,'lsat');
  for(const split of [r.split,r.catalog_split,r.package_split,entry?.split])assert.equal(split,'train');
  assert.equal(r.split_protocol,'local_from_catalog_train');
  assert.equal(r.source_revision,revisions.lsat);assert.equal(r.catalog_commit,catalogCommit);
  assert.ok(entry.pose_url && r.text?.trim());
  const base=resolve(dirname(source),r.package_path);
  const pair=readFileSync(resolve(base,'dataset.jsonl'));
  assert.equal(sha(pair),r.package_pair_sha256);
  assert.equal(sha(readFileSync(resolve(base,'manifest.json'))),r.package_manifest_sha256);
  assert.equal(sha(readFileSync(resolve(base,r.tensors_index))),r.tensor_index_sha256);
  const verified=JSON.parse(pair);
  assert.equal(verified.clip_id,r.clip_id);assert.equal(verified.text,r.text);
  const hash=phraseDigest(r.text);
  if(!references.has(hash))references.set(hash,r.clip_id);
}
assert.ok(references.size);
const output={schema:'lsa-signer-references/1',revision:revisions.lsat,catalog_commit:catalogCommit,
  fit_index_sha256:sha(index),references:[...references].sort(([a],[b])=>a.localeCompare(b))};
writeFileSync(new URL('../pages/datasets/signer-lsat.json',import.meta.url),JSON.stringify(output,null,2)+'\n');
console.log(references.size+' referencias verificadas · '+output.fit_index_sha256);
