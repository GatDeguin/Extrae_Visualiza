import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareCatalog} from '../pages/corpus.mjs';
import {buildSignIndex,matchSigns,createRepertoire} from '../pages/signer-repertoire.mjs';

const rows=prepareCatalog(JSON.parse(readFileSync(new URL('../pages/datasets/lsa64.json',import.meta.url))),'lsa64');
const native=Array.from(rows.values(),row=>({row}));
const phrase=(text,local_role='ajuste')=>({row:{dataset:'lsat',split:'train',local_role,text}});

test('repertorio oficial, prioridad H553 y separación por participante y rol local',()=>{
  const verified=native.find(entry=>entry.row.text==='Agua' && entry.row.split==='train');
  const local={row:verified.row,packageId:'local'};
  const index=buildSignIndex([phrase('El agua.'),phrase('Dos personas','dev_local'),local,...native]);
  assert.equal(index.labels.size,64);
  assert.equal(index.phrases.size,1);
  assert.equal(matchSigns('Agua',index)[0].entry,local);
  assert.deepEqual([...index.labels.values()].map(e=>Number(e.row.signer)<=6),Array(64).fill(true));
  assert.equal(matchSigns('EL AGUA.',index)[0].type,'phrase');
  assert.deepEqual(matchSigns('«Dos personas»',index).map(s=>s.type),['missing']);
});

test('conserva tramos faltantes, orden, repeticiones, acentos y etiquetas de varias palabras',()=>{
  const index=buildSignIndex(native);
  const spans=matchSigns('no   quiero agua, dulce de leche y agua.',index);
  assert.deepEqual(spans.map(s=>s.type),['missing','label','label','missing','label']);
  assert.deepEqual(spans.map(s=>s.text),['no   quiero','agua','dulce de leche','y','agua']);
  assert.equal(matchSigns('año',index)[0].type,'missing');
  assert.equal(matchSigns('DÓNDE',index)[0].entry.row.text,'Dónde');
  assert.equal(matchSigns('apagarlo',index)[0].type,'missing');
  assert.deepEqual(matchSigns('...',index),[]);
});

test('las frases de LSA-T son unidades completas y no se cortan para extraer palabras',()=>{
  const index=buildSignIndex([phrase('¡Muchas gracias!'),...native]);
  assert.deepEqual(matchSigns('¡muchas gracias!',index).map(s=>s.type),['phrase']);
  assert.deepEqual(matchSigns('muchas gracias, agua',index).map(s=>s.type),['missing','label','label']);
  assert.equal(matchSigns('muchas',index)[0].entry,undefined);
});

test('conserva magnitud, separadores, signo, moneda y porcentaje en cifras de una frase',()=>{
  const index=buildSignIndex([phrase('El costo es $8.000.'),phrase('La tasa es 1,5 %')]);
  assert.equal(matchSigns('El costo es $8.000',index)[0].type,'phrase');
  for (const text of ['El costo es −$8.000','El costo es 8.000','El costo es $8,000','La tasa es 1,5','La tasa es 1 5 %'])
    assert.ok(matchSigns(text,index).every(span=>span.type==='missing'),text);
});

test('preserva la modalidad de preguntas y exclamaciones antes de enviar una frase a MANUS',()=>{
  const index=buildSignIndex([phrase('Sale hoy.'),phrase('¿Cómo estás?'),...native]);
  for (const text of ['¿Sale hoy?', '¡Sale hoy!', 'Cómo estás.', '¡Cómo estás!'])
    assert.equal(matchSigns(text,index).some(span=>span.type==='phrase'),false,text);
  assert.equal(matchSigns('¿cómo estás?',index)[0].type,'phrase');
  assert.equal(matchSigns('Gracias.',index)[0].type,'label');
  assert.ok(matchSigns('¿Agua?',index).some(span=>span.type==='missing'));
});

test('el importador descarta una partición reservada antes de agregar un H553',async()=>{
  const dev=native.find(e=>e.row.split==='dev').row;
  const data={schema:'lsa-pages-sequence/1',dataset:'lsa64',split:'dev',id:dev.id,text:dev.text,
    width:1,height:1,frames:[{index:0,timestamp_us:0,points:[]}],
    points_sha256:dev.points_sha256 || 'a'.repeat(64),source_video_sha256:dev.source_video_sha256 || 'b'.repeat(64)};
  const repertoire=createRepertoire({bank:async()=>rows,loaded:()=>undefined},false);
  await assert.rejects(repertoire.addFile(new Blob([JSON.stringify(data)]),new AbortController().signal),/Train/);
  assert.equal(repertoire.index().labels.size,0);
});
