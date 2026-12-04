import assert from 'node:assert/strict';
import test from 'node:test';
import {filterLibrary, referenceSummary, referenceText} from '../visualization_tools/lsa_tensor_studio/web/library-view.js';

const samples = [
  {id: 'a', library: {corpus: 'LSA-T', task: 'translation', participant: 'signer_0', official_split: 'train', local_role: 'dev_local', text: '¿Dónde está el agua?'}},
  {id: 'b', library: {corpus: 'LSA64', task: 'isolated_sign', participant: 9, official_split: 'test', class_id: 54, repetition: 3, text: 'Aterrizar'}},
  {id: 'c', name: 'Cámara de prueba'}
];
const select = opts => filterLibrary(samples, opts).map(item => item.id);

test('filters official split, local role, corpus, participant and text together', () => {
  assert.deepEqual(select({corpus:'LSA-T', split:'Local · dev_local', participant:'Pista de la grabación signer_0', query:'agua donde'}), ['a']);
  assert.deepEqual(select({corpus:'LSA64', split:'Oficial · test', participant:'Participante 9', query:'aterrizar'}), ['b']);
  assert.deepEqual(select({corpus:'LSA64', query:'agua'}), []);
  assert.deepEqual(select({corpus:'local', query:'camara'}), ['c']);
});

test('refers to an isolated sign by label and a translated clip by subtitle', () => {
  assert.equal(referenceText(samples[1].library), 'Etiqueta · Aterrizar');
  assert.match(referenceText(samples[0].library), /^Subtítulo/);
  assert.match(referenceSummary(samples[0].library), /Oficial · train · Local · dev_local/);
  assert.match(referenceSummary(samples[1].library), /Participante 9 · Clase 54 · Repetición 3/);
});
