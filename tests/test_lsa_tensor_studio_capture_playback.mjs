import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {palmOrientation} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/lsa-capture.js';
import {createCapturePlayback} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/capture-playback.js';

function frame(index,{degrees=0,support=[33,478,21,0],segment=1,t=index*33333}={}){
  const q=new Quaternion().setFromAxisAngle(new Vector3(0,0,1),degrees*Math.PI/180);
  const points=Array(21).fill(null);
  for(const [id,xyz] of [[0,[0,0,0]],[5,[-1,2,0]],[9,[0,2,0]],[17,[1,1,0]]])
    points[id]=new Vector3(...xyz).applyQuaternion(q).toArray();
  return {index,frame_index:index,timestamp_us:t,segment_id:segment,source:'x',caption:String(index),support,
    hands:support.slice(2).map(n=>n?points:Array(21).fill(null)),face:{},blendshapes:{},
    rotations:support[2]?{'hand.L':q.toArray(),'index1.L':q.toArray()}:{},
    channels:support[2]?{'index1.L':{flex:index}}:{}};
}
const deg=(a,b)=>a.angleTo(b)*180/Math.PI;
const rotation=c=>new Quaternion().fromArray(c.rotations['hand.L']);
const blank={support:[0,0,0,0]};

test('la apertura de cada ojo sigue su propio reloj: microcambio, cierre, pérdida y reaparición',()=>{
  const p=createCapturePlayback(),a=frame(0),b=frame(1),c=frame(2),d=frame(3),e=frame(4);
  a.eyelidAperture={L:.13,R:.14};
  b.eyelidAperture={R:.1401};
  c.eyelidAperture={R:0};
  e.eyelidAperture={R:.149};
  p.update(a,false,'a');
  assert.deepEqual(p.update(b,true,'a').capture.eyelidAperture,{L:.13,R:.1401});
  assert.deepEqual(p.update(c,true,'a').capture.eyelidAperture,{L:.13,R:0});
  assert.deepEqual(p.update(d,true,'a').capture.eyelidAperture,{L:.13,R:0});
  assert.deepEqual(p.update(e,true,'a').capture.eyelidAperture,{R:.149});
  assert.deepEqual(b.eyelidAperture,{R:.1401});assert.equal(d.eyelidAperture,undefined);
});

test('un coeficiente recién observado, una búsqueda o un cambio de segmento cancelan el contorno previo',()=>{
  for(const change of ['coeficiente','búsqueda','segmento','fuente']){
    const p=createCapturePlayback(),a=frame(0),b=frame(1,{segment:change==='segmento'?2:1});
    a.eyelidAperture={L:.13,R:.14};
    if(change==='coeficiente')b.blendshapes={eyeBlinkLeft:0,eyeSquintRight:.2};
    p.update(a,false,'a');
    assert.equal(p.update(b,change!=='búsqueda',change==='fuente'?'b':'a').capture.eyelidAperture,undefined);
  }
});

test('una pérdida facial o corporal no prolonga un contorno ocular ya vencido',()=>{
  for(const support of [[33,0,0,0],[0,0,0,0]]){
    const p=createCapturePlayback(),a=frame(0),b=frame(1,{t:90000}),c=frame(2,{support,t:130000});
    a.eyelidAperture={L:.08,R:.16};b.eyelidAperture={R:.155};b.faceMotion={eyeBlinkRight:.1};
    p.update(a,true,'a');p.update(b,true,'a');
    assert.deepEqual(p.update(c,true,'a').capture.eyelidAperture,{R:.155});
  }
});

test('una ceja ocluida vence desde su propia observación incluso durante un hueco facial o corporal',()=>{
  for(const support of [[33,0,0,0],[0,0,0,0]]){
    const play=createCapturePlayback();
    const first=frame(0),partial=frame(1,{t:80000});
    first.faceMotion={browOuterUpLeft:.8,eyeBlinkRight:1};
    partial.faceMotion={jawOpen:.5};
    play.update(first,true,'a');
    assert.equal(play.update(partial,true,'a').capture.faceMotion.eyeBlinkRight,1);
    const occluded=t=>frame(t,{t,support});
    assert.equal(play.update(occluded(110000),true,'a').capture.faceMotion.browOuterUpLeft,.8);
    const expired=play.update(occluded(140000),true,'a').capture;
    assert.deepEqual(expired.faceMotion,{jawOpen:.5});
    assert.equal(expired.face.jaw,.5);
    assert.deepEqual(partial.faceMotion,{jawOpen:.5});
  }
});

test('la nueva medida común del entrecejo reemplaza las estimaciones laterales previas',()=>{
  const p=createCapturePlayback(),a=frame(0),b=frame(1);
  a.faceMotion={browInnerUpLeft:.9,browInnerUpRight:0};
  b.faceMotion={browInnerUp:0};b.blendshapes={browInnerUp:0};
  p.update(a,false,'a');
  assert.deepEqual(p.update(b,true,'a').capture.faceMotion,{browInnerUp:0});
});

test('un cero observado, una pausa y un segmento nuevo descartan expresiones retenidas',()=>{
  for(const options of [{playing:true,segment:1},{playing:false,segment:1},{playing:true,segment:2}]){
    const p=createCapturePlayback(),a=frame(0),b=frame(1,{segment:options.segment});
    a.faceMotion={eyeBlinkLeft:1,mouthPucker:.8}; b.faceMotion={eyeBlinkLeft:0};
    p.update(a,false,'a');const view=p.update(b,options.playing,'a').capture;
    assert.equal(view.faceMotion.eyeBlinkLeft,0);
    assert.equal(view.faceMotion.mouthPucker,options.playing&&options.segment===1?.8:undefined);
    assert.deepEqual(b.faceMotion,{eyeBlinkLeft:0});
  }
});

test('la pérdida total conserva una imagen identificada hasta 120 ms desde la última muestra observada',()=>{
  const p=createCapturePlayback(),start=frame(0);
  p.update(start,false,'a');
  for(let i=1;i<=3;i++){
    const raw=frame(i,{...blank,segment:2});
    const v=p.update(raw,true,'a');
    assert.equal(v.capture,start);
    assert.match(v.notice,/cuadro 0/);
    assert.deepEqual(raw.support,blank.support);
  }
  const expired=frame(4,blank);
  assert.deepEqual(p.update(expired,true,'a'),{capture:expired,notice:''});
});

test('la pausa, la búsqueda, el reinicio y un cambio de fuente descartan la imagen retenida',()=>{
  for(const [playing,stream,index,t,reset] of [[false,'a',2,66666,false],[true,'a',0,0,false],
    [true,'a',12,900000,false],[true,'b',2,66666,false],[true,'a',2,66666,true]]){
    const p=createCapturePlayback();
    p.update(frame(0),true,'a');p.update(frame(1,blank),true,'a');
    if(reset)p.update(null,false,'a');
    const raw=frame(index,{...blank,t});
    assert.deepEqual(p.update(raw,playing,stream),{capture:raw,notice:''});
  }
});

test('el salto se acota en rig y mano HD, con forma de dedos y datos de exportación intactos',()=>{
  const p=createCapturePlayback(),a=frame(0),b=frame(1,{degrees:160}),original=structuredClone(b);
  p.update(a,false,'a');
  const v=p.update(b,true,'a');
  assert.ok(Math.abs(deg(rotation(a),rotation(v.capture))-48)<.01);
  assert.ok(Math.abs(deg(palmOrientation(a.hands[0]),palmOrientation(v.capture.hands[0]))-48)<.01);
  const span=h=>new Vector3(...h[5]).distanceTo(new Vector3(...h[17]));
  assert.ok(Math.abs(span(b.hands[0])-span(v.capture.hands[0]))<1e-8);
  assert.equal(v.capture.hands[0][8],null);
  assert.equal(p.update(b,true,'a').capture,v.capture);
  assert.deepEqual(b,original);
  assert.equal(p.update(b,false,'a').capture,b);
});

test('los giros ordinarios, una orientación equivalente y el primer cuadro de otro segmento son exactos',()=>{
  const p=createCapturePlayback(),a=frame(0),b=frame(1,{degrees:20});
  p.update(a,false,'a');
  assert.deepEqual(p.update(b,true,'a').capture,b);
  const c=frame(2,{degrees:20});c.rotations['hand.L']=c.rotations['hand.L'].map(x=>-x);
  assert.deepEqual(p.update(c,true,'a').capture,c);
  const d=frame(3,{degrees:170,segment:3});
  assert.equal(p.update(d,true,'a').capture,d);
});

test('una mano retenida vence aunque el cuerpo siga presente y nunca aparece una mano sin historia',()=>{
  const p=createCapturePlayback(),a=frame(0);
  p.update(a,false,'a');
  for(let i=1;i<=4;i++){
    const b=frame(i,{support:[33,478,0,0]});
    const v=p.update(b,true,'a');
    assert.equal(v.capture.support[2],i<4?21:0);
    assert.equal(v.capture.support[3],0);
    assert.equal(v.capture.rotations['hand.L'],i<4?a.rotations['hand.L']:undefined);
    assert.equal(v.capture.channels['index1.L'],i<4?a.channels['index1.L']:undefined);
    assert.deepEqual(b.support,[33,478,0,0]);
  }
  p.update(frame(5),true,'a');
  assert.equal(p.update(frame(6,{support:[33,478,0,0],segment:7}),true,'a').capture.support[2],0);
});

test('un hueco facial breve conserva la expresión y respeta la orientación actual de la cabeza',()=>{
  const p=createCapturePlayback(),a=frame(0),b=frame(1,{support:[33,0,0,0]});
  a.face={jaw:.4};a.blendshapes={jawOpen:.4};a.rotations.head=[0,0,0,1];
  b.rotations.head=[0,0,1,0];
  p.update(a,false,'a');
  const {capture,notice}=p.update(b,true,'a');
  assert.deepEqual(capture.support,[33,478,21,0]);
  assert.deepEqual(capture.face,{jaw:.4});
  assert.equal(capture.rotations.head,b.rotations.head);
  assert.match(notice,/rostro y mano izquierda/);
  assert.deepEqual(b.face,{});
  assert.deepEqual(p.update(b,false,'a').capture.support,[33,0,0,0]);
});
