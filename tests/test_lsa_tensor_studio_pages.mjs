import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {demoFrame, detectedFrame, regionTensor, relationsFor} from '../pages/frames.mjs';
import {avatarModeFromRoute,createStudioBridge} from '../visualization_tools/lsa_tensor_studio/web/studio-bridge.js';
import {sameSample} from '../pages/record-viewport.mjs';

test('Avatar 3D abre por defecto y las rutas explícitas de MANUS y comparación tienen prioridad',()=>{
  for(const [route,mode] of [['','puntos'],['view=avatar','puntos'],['view=manus','personaje'],['modo=personaje','personaje'],
    ['view=manus&modo=puntos','puntos'],['view=manus&vista=left','personaje'],['modo=invalido','puntos'],
    ['ejercicio=pinch&vista=left','puntos'],['entrada=voz','puntos'],['entrada=voz&view=manus','personaje'],
    ['entrada=voz&modo=comparar','comparar'],['view=avatar&modo=comparar','comparar']]){
    assert.equal(avatarModeFromRoute(new URLSearchParams(route)),mode);
  }
});

test('ambas vistas comparten la referencia al cuadro',()=>{
  const id={frameIndex:'14',timestampUs:'33367'};
  assert.ok(sameSample(id,{...id}));
  assert.ok(!sameSample(id,{...id,timestampUs:'33368'}));
  assert.ok(!sameSample(id,{...id,frameIndex:'15'}));
});

test('el ejemplo anima las dos manos y conserva los 553 slots del extractor', () => {
  const face=JSON.parse(readFileSync(new URL('../pages/canonical-face.json',import.meta.url)));
  const start=demoFrame(face,0), middle=demoFrame(face,3);
  assert.equal(start.native_xyz.length,553);
  assert.equal(start.usable.slice(33,511).filter(Boolean).length,478);
  assert.equal(start.world.pose.length,33);
  for (const tip of [519,540]) assert.notDeepEqual(start.native_xyz[tip],middle.native_xyz[tip]);
});

test('los puntos ausentes conservan su índice y quedan fuera de los cálculos', () => {
  const p=(x,y,visibility=1)=>({x,y,z:0,visibility});
  const f=detectedFrame({poseLandmarks:[[p(0,0),p(1,1),p(.5,.5,.1)]]},640,320,.125,4);
  assert.equal(f.timestamp_us,125000);
  assert.deepEqual(f.usable.slice(0,4),[true,true,false,false]);
  assert.deepEqual(regionTensor(f,[0,1,2,3]),{count:2,covariance:[[1,.5],[.5,.25]]});
  assert.equal(regionTensor(f,[511,512]).covariance,null);
  assert.deepEqual(relationsFor(f,[{kind:'a',source:0,target:1},{kind:'b',source:1,target:2}]),
    [{kind:'a',source:0,target:1,value:Math.hypot(2,1)}]);
});

test('MANUS reutiliza su ventana y recibe el último cuadro al cargar o volver a la vista', () => {
  const messages = [], children = [];
  const canvas = {};
  const child = {
    postMessage: (data, origin) => messages.push({data, origin}),
    manusRecordingCanvas: () => canvas,
  };
  const iframe = new EventTarget();
  Object.assign(iframe, {contentWindow: child, contentDocument: {defaultView: child, getElementById: () => ({})}});
  const window = new EventTarget();
  const status = {hidden: false};
  const host = {
    ownerDocument: {defaultView: window, createElement: () => iframe},
    append: el => children.push(el), querySelector: () => status,
  };
  const picked=[],focused=[];
  const mount=new EventTarget();
  const model={selectPoint:id=>picked.push(id),setView:key=>focused.push(key)};
  const studio = createStudioBridge(host,{mount,getModel:()=>model});
  const frame = {index: 4}, next = {index: 7};
  studio.update(frame, 'Ejemplo', 'Primera seña');
  assert.equal(children.length, 0);
  studio.setVisible(true);
  assert.deepEqual(children, [iframe]);
  const url = new URL(iframe.src);
  assert.ok(url.pathname.endsWith('/manus-estudio/index.html'));
  assert.equal(url.search, '?lsa=1');
  const ready = (origin, source) => window.dispatchEvent(Object.assign(new Event('message'), {
    origin, source, data: {type: 'lsa:ready'},
  }));
  ready('https://otro.invalid', child);
  ready(url.origin, {});
  assert.equal(messages.length, 0);
  iframe.dispatchEvent(new Event('load'));
  assert.deepEqual(messages.at(-1), {data: {type: 'lsa:frame', frame, source: 'Ejemplo', caption: 'Primera seña', playing:false, stream:'Ejemplo'}, origin: url.origin});
  ready(url.origin, child);
  assert.equal(studio.recordingCanvas(), canvas);
  studio.update(frame, 'Ejemplo', 'Subtítulo corregido');
  assert.equal(messages.at(-1).data.caption, 'Subtítulo corregido');
  studio.update(frame, 'Ejemplo', 'Subtítulo corregido', true, 'paquete-1');
  assert.equal(messages.at(-1).data.playing, true);
  const duringPlayback=messages.length;
  studio.update(frame, 'Ejemplo', 'Subtítulo corregido', false, 'paquete-1');
  assert.equal(messages.length, duringPlayback+1);
  assert.equal(messages.at(-1).data.playing, false);
  studio.setVisible(false);
  assert.deepEqual(messages.at(-1).data, {type: 'lsa:visibility', visible: false});
  assert.equal(studio.recordingCanvas(), null);
  const count = messages.length;
  studio.update(next, 'Webcam', '');
  assert.equal(messages.length, count);
  studio.setVisible(true);
  assert.equal(children.length, 1);
  assert.deepEqual(messages.at(-1).data, {type: 'lsa:frame', frame: next, source: 'Webcam', caption: '', playing:false, stream:'Webcam'});
  const signal=(type,detail)=>mount.dispatchEvent(Object.assign(new Event(type),{detail}));
  signal('avatar-focus','left');
  assert.deepEqual(messages.at(-1).data,{type:'lsa:focus',focus:'hand.L'});
  signal('avatar-point',519);
  assert.equal(picked.at(-1),519);
  assert.deepEqual(messages.at(-1).data,{type:'lsa:point',slot:519});
  for(const data of [{type:'lsa:focus-changed',focus:'face'},{type:'lsa:point-changed',slot:38}]){
    window.dispatchEvent(Object.assign(new Event('message'),{data,source:child,origin:url.origin}));
  }
  assert.equal(focused.at(-1),'face');
  assert.equal(picked.at(-1),38);
  studio.setPoint(553);
  assert.equal(picked.at(-1),38);
  studio.update(null,'Otro','');
  assert.equal(picked.at(-1),null);
});

