import {test} from 'node:test';
import assert from 'node:assert/strict';
import {filterRows,mergeIndex,prepareCatalog,provenance,readCorpusIndex,readLsatText} from '../pages/corpus.mjs';
import {catalogCommit,catalogIndexSha,revisions} from '../pages/repos-train.mjs';
import {frameAt,readSequence,sequenceFrame} from '../pages/corpus-sequence.mjs';
import {decodeLsa64} from '../pages/corpus-native.mjs';
import {localDigest} from '../pages/local-digest.mjs';
import {predictionText} from '../pages/prediction.mjs';
import {createHash} from 'node:crypto';

const lsat={id:'una-grabacion_7',split:'train',video_ref:'una-grabacion'};
const lsa64={id:'001_007_005',split:'dev',signer:7,repetition:5,class_id:1,text:'Opaco'};
function catalog(dataset,row) {
  return prepareCatalog({dataset,catalog_commit:catalogCommit,catalog_index_sha256:catalogIndexSha,revision:revisions[dataset],rows:[row]},dataset);
}
const sourceHash='1'.repeat(64), pointsHash='2'.repeat(64);
const pair = {schema:'lsa-repos-train-pair/1',dataset:'lsat',clip_id:lsat.id,split:'train',native_points:553,
  frames:3,source_video_sha256:sourceHash,source_revision:revisions.lsat,points_sha256:pointsHash,
  catalog_commit:catalogCommit,catalog_index_sha256:catalogIndexSha,recording:lsat.video_ref,text:'¿Qué pasó?'};
function sequence() {
  return {schema:'lsa-pages-sequence/1',dataset:'lsat',id:lsat.id,split:'train',width:480,height:360,
    source_video_sha256:sourceHash,points_sha256:pointsHash,frames:[
      {index:1,timestamp_us:2500,points:[]},
      {index:3,timestamp_us:93250,points:[[0,0,.3,null],[7,.1,.1,-.01,0]]},
      {index:5,timestamp_us:113000,points:[[511,.4,.6,0]]}],
    cues:[{start_us:93250,end_us:113000,text:'¿Qué pasó?'}]};
}
test('catálogo por corpus, clase, participante y búsqueda sin diacríticos',()=>{
  const row=catalog('lsa64',lsa64).get(lsa64.id), clip={...lsat,text:'¿Qué pasó?'};
  assert.equal(filterRows([row],{signer:'7',classId:'1',split:'dev',query:'opaco 007'}).length,1);
  assert.equal(filterRows([row],{signer:'3'}).length,0);
  assert.equal(filterRows([row],{material:'points'}).length,0);
  assert.deepEqual(filterRows([clip,row],{query:'paso graba'}),[clip]);
  assert.equal(provenance(row).target_unit,'isolated_sign_class');
  assert.equal(provenance(row).word_sign_alignment,null);
  assert.equal(provenance({...clip,dataset:'lsat'}).target_unit,'complete_video_published_text');
});
test('CSV vincula por ID y grabación y conserva comillas, comas y saltos en la referencia',()=>{
  const ds=catalog('lsat',lsat);
  const csv='\uFEFFid,label,video\r\nuna-grabacion_7,"Dijo ""hola"",\ny siguió.",una-grabacion\r\n';
  assert.equal(readLsatText(csv,ds).get(lsat.id),'Dijo "hola",\ny siguió.');
  assert.throws(()=>readLsatText(csv.replace(/una-grabacion\r\n$/,'otra\r\n'),ds),/Grabación/);
  assert.throws(()=>readLsatText('id,video\n1,a',ds),/columnas/);
});
test('índices H553 con y sin partición local y manifiesto RGB',()=>{
  const row=catalog('lsat',lsat).get(lsat.id);
  const v2={...pair,schema:'lsa-repos-train-pair/2',split:'dev',catalog_split:'train',package_split:'train'};
  for (const entry of [pair,v2]) {
    const [meta]=readCorpusIndex(JSON.stringify(entry)), joined=mergeIndex(row,meta);
    assert.equal(joined.source_video_sha256,sourceHash);
    assert.equal(joined.points_sha256,pointsHash);
    assert.equal(joined.split,'train');
    assert.equal(joined.local_role,entry===v2?'dev':undefined);
    assert.throws(()=>mergeIndex({...row,split:'test'},meta),/partición/);
  }
  const rgb={...lsa64,dataset:'lsa64',revision:revisions.lsa64,files:{video:{bytes:2000,sha256:sourceHash}}};
  const [video]=readCorpusIndex(JSON.stringify(rgb));
  assert.equal(video.video_bytes,2000);
  assert.equal(video.points_sha256,undefined);
  assert.throws(()=>readCorpusIndex(JSON.stringify({...pair,native_points:543})),/H553/);
});
test('H553 conserva huecos, máscaras, reloj irregular y límites de subtítulo',()=>{
  const row=mergeIndex(catalog('lsat',lsat).get(lsat.id),readCorpusIndex(JSON.stringify(pair))[0]);
  const data=sequence(), loaded=readSequence(data,row);
  assert.deepEqual([0,93000,93250,120100].map(t=>frameAt(loaded.frames,t)),[0,0,1,2]);
  assert.equal(sequenceFrame(loaded,0).usable.some(Boolean),false);
  const f=sequenceFrame(loaded,1);
  assert.equal(f.timestamp_us,93250);
  assert.equal(f.frame_index,3);
  assert.deepEqual(f.native_xyz[0],[0,.3,null]);
  assert.equal(f.usable[0],true); assert.equal(f.usable[7],false);
  assert.equal(f.native_xyz[532],null); assert.equal(f.usable.length,553);
  assert.deepEqual(loaded.cues,[{start:.09325,end:.113,text:'¿Qué pasó?'}]);
  assert.throws(()=>readSequence(data,{...row,id:'otro'}),/partición/);
  assert.throws(()=>readSequence({...data,points_sha256:sourceHash},row),/huella/);
  const damaged=sequence(); damaged.frames[2].points.push([511,0,1,0]);
  assert.throws(()=>readSequence(damaged,row),/duplicado/);
  assert.deepEqual(readSequence({...data,dataset:'lsa64',id:lsa64.id,split:'dev'},catalog('lsa64',lsa64).get(lsa64.id)).cues,[]);
  const isolated={...data,dataset:'lsa64',id:lsa64.id,split:'dev',cue_source:'attached'};
  assert.deepEqual(readSequence(isolated,catalog('lsa64',lsa64).get(lsa64.id)).cues,loaded.cues);
});

test('una webcam sin RGB ni referencia reproduce H553 y reconoce su propia predicción',()=>{
  const data={...sequence(),schema:'lsa-studio-sequence/1',dataset:null,split:null,id:'cam-01',
    package_id:'cam-01',tensor_index_sha256:'3'.repeat(64),source_video_sha256:null};
  const seq=readSequence(data);
  assert.equal(seq.frames.length,3);
  assert.equal(seq.cues[0].text,'¿Qué pasó?');
  assert.throws(()=>readSequence({...data,dataset:'lsat'}),/identidad/);
  assert.throws(()=>readSequence(sequence()),/catálogo/);
  assert.throws(()=>readSequence(data,catalog('lsat',lsat).get(lsat.id)),/catálogo/);
  const source={...seq,frames:seq.frames.length};
  const result={schema:'lsa-h553-prediction/1',task:'translation',dataset:'lsat',checkpoint_sha256:sourceHash,
    points_sha256:seq.points_sha256,tensor_index_sha256:seq.tensor_index_sha256,package_id:data.id,
    frames:3,stop:'eos',text:'Una frase.'};
  assert.match(predictionText(result,source),/Traducción generada · Una frase/);
  assert.match(predictionText({...result,dataset:'lsa64',task:'isolated_sign',text:''},source),/no generó texto/);
  for (const change of [{package_id:'otra'},{points_sha256:sourceHash},{tensor_index_sha256:sourceHash},{frames:5}])
    assert.throws(()=>predictionText({...result,...change},source),/otra secuencia/);
});

test('un NPY de 75 puntos mantiene la mano derecha, el rostro ausente y el reloj nominal',()=>{
  const header=Buffer.from("{'descr': '<f8', 'fortran_order': False, 'shape': (2, 225), }\n");
  const bytes=new ArrayBuffer(10+header.length+2*225*8), view=new DataView(bytes);
  new Uint8Array(bytes,0,8).set([147,78,85,77,80,89,1,0]);
  view.setUint16(8,header.length,true); new Uint8Array(bytes,10,header.length).set(header);
  view.setFloat64(10+header.length+33*3*8,.6,true);
  const seq=decodeLsa64(bytes,2), f=sequenceFrame(seq,0);
  assert.deepEqual(f.native_xyz[532],[.6,0,0]); assert.equal(f.usable[511],false);
  assert.equal(f.usable.slice(33,511).some(Boolean),false);
  assert.equal(f.time_valid,false); assert.equal(seq.frames[1].timestamp_us,16667);
  assert.throws(()=>decodeLsa64(bytes,3),/NPY/);
});

test('dos variantes RGB conservan la asociación del índice H553 al extraer la referencia',()=>{
  const row={...catalog('lsat',lsat).get(lsat.id),source_video_sha256:'a'.repeat(64)};
  const joined=mergeIndex(row,readCorpusIndex(JSON.stringify(pair))[0]);
  assert.equal(joined.video_variants.length,2);
  assert.doesNotThrow(()=>readSequence(sequence(),joined));
  assert.throws(()=>readSequence({...sequence(),source_video_sha256:row.source_video_sha256},joined),/RGB/);
});

test('SHA local en HTTP de la LAN comprueba vectores conocidos, bloques y un buffer con desplazamiento',()=>{
  const abc=new TextEncoder().encode('abc');
  assert.equal(localDigest(abc,'SHA-1'),'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(localDigest(abc,'SHA-256'),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  for (const algorithm of ['SHA-1','SHA-256']) for (const n of [0,55,56,63,64,65,119,120,100000]) {
    const bytes=Uint8Array.from({length:n+2},(_,i)=>i%251).subarray(1,n+1);
    assert.equal(localDigest(bytes,algorithm),createHash(algorithm.replace('-','').toLowerCase()).update(bytes).digest('hex'));
  }
});
