import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {prepareCatalog} from '../pages/corpus.mjs';
import {buildSignIndex,matchSigns} from '../pages/signer-repertoire.mjs';
import {fitSignRetrieval} from '../pages/signer-retrieval.mjs';

const catalog=JSON.parse(readFileSync(new URL('../pages/datasets/lsa64.json',import.meta.url)));
const entries=Array.from(prepareCatalog(catalog,'lsa64').values(),row=>({row}))
  .filter(entry=>entry.row.split==='train' && entry.row.pose_url);

// Published text and IDs from the verified lsat-local-train.jsonl index.
const phrases=[
  ['lsa-noticias-en-lengua-de-senas-argentina-resumen-semanal-22082021_28','además, esos clubes no pueden tener deudas.'],
  ['lsa-noticias-en-lengua-de-senas-argentina-resumen-semanal-23052021_291','beber con moderación. prohibida su venta a menores de 18 años.'],
  ['lsa-noticias-en-lengua-de-senas-argentina-resumen-semanal-24102021_49','la factura del alojamiento es por $8.000.'],
  ['como-reducir-el-consumo-de-productos-plasticos-episodio-5-en-lengua-de-senas-argentina-lsa_28','si lo medimos, estaríamos hablando de 1,6 millones kilómetros cuadrados.']
].map(([id,text])=>({row:{id,text,dataset:'lsat',split:'train',local_role:'ajuste'}}));

// Fixed, authored challenges, distinct from the indexed texts and unused in
// the IDF fit. This tests reference retrieval, not translation or ASR.
const variants=[
  ['las monedas','Moneda'],['caramelos','Caramelo'],['fotos','Foto'],['países','País'],
  ['bailando','Bailar'],['corriendo','Correr'],['comprando','Comprar'],['ayudando','Ayudar'],
  ['gracais','Gracias'],['brillnate','Brillante'],['espuamdera','Espumadera'],['graciass','Gracias'],
  ['además esos clbues no pueden tener deudas',phrases[0].row.text],
  ['beber con moderación prohibida su vetna a menores de 18 años',phrases[1].row.text],
  ['la factuura del alojamiento es por $8.000',phrases[2].row.text],
  ['si lo medimos estaríamos habladno de 1,6 millones kilómetros cuadrados',phrases[3].row.text],
];
const unknown=[
  'astronave','qué hora es','dolor de muela','nanotecnología','banco','hombro','mujiendo','comprando ½',
  '¿comprando?','¡caramelos!',
  'no comprando','nunca bailar','comprando dos','agua izquierda','país sin agua','donde','pais',
  'además esos clubes pueden tener deudas','esos clubes no pueden tener deudas',
  'beber con moderación prohibida su venta a menores de 19 años',
  'la factura del alojamiento es por 8.000','la factura del alojamiento es por $-8.000',
  'la factura del alojamiento es por $− 8.000','la factura del alojamiento es por $8.000%',
  'sí lo medimos estaríamos hablando de 1,6 millones kilómetros cuadrados',
  'si lo medimos estaríamos hablando de 16 millones kilómetros cuadrados',
];
test('recuperación sobre 64 etiquetas oficiales de Train y cuatro subtítulos de ajuste',t=>{
  const index=buildSignIndex([...entries,...phrases]);
  assert.equal(index.labels.size,64);assert.equal(index.phrases.size,4);
  const model=fitSignRetrieval(index);
  for(const [input,expected] of variants){
    assert.ok(matchSigns(input,index).some(span=>span.type==='missing'),input);
    const hit=model.suggest(input);
    assert.equal(hit?.entry.row.text,expected,input);
    assert.equal(hit.entry.row.split,'train');
    assert.ok(hit.score>0 && hit.score<=1);
  }
  for(const input of unknown)assert.equal(model.suggest(input),null,input);
  t.diagnostic(variants.length+' referencias recuperadas de '+variants.length+' variantes. '+
    unknown.length+' abstenciones de '+unknown.length+' controles negativos.');
});

test('el orden, la lateralidad, las tildes y el rol de ajuste limitan las propuestas',()=>{
  const entry=(text,overrides={})=>({row:{dataset:'lsat',split:'train',local_role:'train',text,...overrides}});
  const regular=entry('él mueve la mano izquierda dos veces');
  const index=buildSignIndex([regular]);
  // Even a malformed caller-provided index cannot fit a held-out reference.
  index.phrases.set('dev',entry('guardar en privado',{split:'dev'}));
  index.phrases.set('local-dev',entry('guardar en secreto',{local_role:'dev'}));
  const model=fitSignRetrieval(index);
  for(const text of ['el mueve la mano izquierda dos veces','él mueve la mano derecha dos veces',
    'él mueve la mano izqueirda dos veces','él mueve la mano izquierda tres veces',
    'dos veces él mueve la mano izquierda','guardaar en privado','guardaar en secreto',
    '',' ','---'])assert.equal(model.suggest(text),null,text);
  assert.equal(model.suggest('él mueve la mano izquierda dos vecees')?.entry,regular);
});

test('dos referencias igualmente próximas dejan la propuesta sin resolver',()=>{
  const entrada=(text,id)=>({row:{text,id,split:'train',local_role:'ajuste',dataset:'lsat'}});
  const a=entrada('carrera larga dentro del parque.','a');
  const b=entrada('carrera larga, dentro del parque','b');
  const model=fitSignRetrieval({labels:new Map(),phrases:new Map([['a',a],['b',b]])});
  const query='carrera larag dentro del parque';
  assert.equal(fitSignRetrieval(buildSignIndex([a])).suggest(query)?.entry,a);
  assert.equal(model.suggest(query),null);
});

test('las señas de una declaración, una pregunta y una exclamación conservan su modalidad',()=>{
  const texts=['El tren sale hoy.','¿El tren llega mañana?','¡El tren viene pronto!'];
  const rows=texts.map(text=>({row:{text,dataset:'lsat',split:'train',local_role:'ajuste'}}));
  const model=fitSignRetrieval(buildSignIndex(rows));
  for(const query of ['¿El tren sale hoy?','El tren sale hoy?','¡El tren sale hoy!',
    'El tren llega mañana.','El tren viene pronto.','¿El tren viene pronto?',
    'El tren ¿llega mañana?'])assert.equal(model.suggest(query),null,query);
  assert.equal(model.suggest('¿El tren llega mañaan?')?.entry,rows[1]);
  assert.equal(model.suggest('¡El tren viene prontoo!')?.entry,rows[2]);
});

// Set LSA_SIGNER_TRAIN_INDEX to the verified lsat-local-train.jsonl to repeat
// the full-corpus spelling challenge outside the portable test suite.
test('permutación sistemática y negación en todo el repertorio de ajuste',
  {skip:!process.env.LSA_SIGNER_TRAIN_INDEX},t=>{
    const bytes=readFileSync(process.env.LSA_SIGNER_TRAIN_INDEX);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),
      '51f683471af278deffe01361afcb1be718bff1797a6ee5c0c911b380dda1d8ad');
    const extra=bytes.toString().trim().split(/\r?\n/u).map(line=>{
      const row=JSON.parse(line);
      assert.equal(row.catalog_split,'train');assert.equal(row.split,'train');
      return {row:{text:row.text,id:row.clip_id,dataset:row.dataset,split:row.catalog_split,local_role:row.split}};
    });
    const index=buildSignIndex(entries.concat(extra)), model=fitSignRetrieval(index);
    for(const bank of [index.labels,index.phrases]){
      let correct=0,probes=0;
      for(const entry of bank.values()){
        const text=entry.row.text.toLowerCase();
        assert.equal(model.suggest('no '+text),null,text);
        const distinctPair=/([a-z])(?!\1)[a-z]/u;
        const word=text.match(/\p{L}+/gu).find(w=>w.length>=5 && distinctPair.test(w));
        if(!word)continue;
        const {index:i}=word.match(distinctPair);
        const changed=word.slice(0,i)+word[i+1]+word[i]+word.slice(i+2);
        const hit=model.suggest(text.replace(word,changed));probes++;
        if(hit){assert.equal(hit.entry,entry,text);correct++;}
      }
      t.diagnostic(`${correct}/${probes} recuperadas, ${probes-correct} abstenciones, ${bank.size} negaciones rechazadas.`);
    }
});
