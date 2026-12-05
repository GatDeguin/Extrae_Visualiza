import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {createHandReconstructor} from '../visualization_tools/lsa_tensor_studio/web/hand-reconstruction.js';
import {applyHandMotion} from '../visualization_tools/lsa_tensor_studio/web/hand-kinematics.js';

const v=(x,y,z)=>new Vector3(x,y,z);
const rawHand=(side=0)=>{
  const p=[v(0,0,0)];
  const sign=side ? -1 : 1;
  [.065,.04,.014,-.014,-.04].forEach((x,d)=>{
    for(let j=0;j<4;j++) p.push(v(sign*(x+(d ? 0 : .018*j)),(d ? .10 : .045)+.024*j,-.002*j*j));
  });
  return p;
};
const move=(hand,x,y,z)=>hand.map(p=>p.clone().add(v(x,y,z)));
const archive=(hand)=>hand && ({points:hand.map(p=>p?.toArray() ?? null),inferred:Array(21).fill(false),
  opposition:.31,roll:[.04,.03,.02,.01,0],pressure:[0,0,0,0,0],contacts:[],width:.08,palmDepth:.032,
  palmLength:.10,digitWidth:Array(5).fill(1),digitDepth:Array(5).fill(1)});
function sample(i=0,left=rawHand(),right=null,options={}) {
  const p=Array(553).fill(null);
  p[11]=v(.22,.19,-.2);p[12]=v(-.22,.19,-.2);
  p[13]=v(.04,-.22,-.08);p[14]=v(-.19,-.25,-.18);
  p[15]=left?.[0]?.clone() ?? v(0,0,0); p[16]=right?.[0]?.clone() ?? v(-.22,-.42,-.21);
  left?.forEach((point,k)=>p[511+k]=point); right?.forEach((point,k)=>p[532+k]=point);
  const frame={timestamp_us:i*33000,frame_index:i,time_valid:true,segment_id:1,width:1000,height:1000,
    native_xyz:p.map(p=>p?.toArray()??null),usable:p.map(Boolean),...options};
  return {p,frame};
}
const update=(solver,s)=>solver.update(s.frame,s.p);
const distance=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
const magnitude=a=>Math.hypot(...a);
const addDepth=(s,index,p)=>{s.p[index]=p;s.frame.native_xyz[index]=p.toArray();s.frame.usable[index]=true;};
const packageSample=(i,a,b)=>sample(i,a,b,{hand_motion:[archive(a),archive(b)]});

test('causal output fits straight shafts, exposes pivots and never modifies observations or masks',()=>{
  const solver=createHandReconstructor(),source=sample(),before=JSON.stringify(source);
  const hand=update(solver,source)[0];
  assert.deepEqual(JSON.stringify(source),before);
  assert.equal(hand.points.length,21);assert.equal(hand.controls.digits.length,5);
  assert.equal(hand.controls.wrist.radius.length,2);
  for(const normal of hand.padNormals) assert(Math.abs(magnitude(normal)-1)<1e-8);
  assert(distance(hand.controls.digits[2].rootPivot,hand.points[9])>0);
  assert.equal(hand.controls.digits[2].hinges.length,2);
  assert(hand.controls.digits[0].flexionAxis.some((v,i)=>Math.abs(v-hand.controls.digits[0].abductionAxis[i])>.2));
  const rendered=applyHandMotion({hand_motion:[hand,null]},source.p).positions;
  assert(distance(rendered[518].toArray(),source.p[518].toArray())>1e-5);
  assert.deepEqual(update(solver,source)[0],hand);
  JSON.stringify(hand,(_,v)=>{if(typeof v==='number') assert(Number.isFinite(v)); return v;});
});

test('una palma observada conserva la reconstrucción causal si falta el ajuste archivado',()=>{
  const solver=createHandReconstructor(), right=rawHand(1);
  const source=sample(2,null,right,{hand_motion:[null,null]});
  const original=JSON.stringify(source.frame);
  const [left,hand]=update(solver,source);
  assert.equal(left,null);
  assert.equal(hand.solver,'browser-causal');
  assert.equal(hand.supportedPoints,21);
  assert.deepEqual(hand.points,update(createHandReconstructor(),sample(2,null,right))[1].points);
  assert.equal(JSON.stringify(source.frame),original);
  assert.deepEqual(update(solver,sample(3,null,null,{hand_motion:[null,null]})),[null,null]);
});

test('a calibrated set of lengths stays fixed in a hook and independently extended distal phalanx',()=>{
  const solver=createHandReconstructor(),left=rawHand(), lengths=Array.from({length:5},()=>[.031,.023,.016]);
  const calibrated={width:.08,palmLength:.10,lengths};
  function run(i,tip) {
    left[6]=v(.04,.131,0);left[7]=v(.04,.131,-.023);left[8]=tip;
    return update(solver,sample(i,left,null,{anthropometry:{hands:[calibrated,null]}}))[0];
  }
  const hook=run(0,v(.04,.115,-.023)),extended=run(1,v(.04,.146,-.023));
  for(const h of [hook,extended]) for(let j=0;j<3;j++)
    assert(Math.abs(distance(h.points[5+j],h.points[6+j])-lengths[1][j])<1e-7);
  assert(Math.abs(hook.controls.digits[1].hinges[1].flexion-extended.controls.digits[1].hinges[1].flexion)>1);
});

test('recent loss uses only same-side wrist support, then expires and resets on cuts',()=>{
  const solver=createHandReconstructor();
  update(solver,sample());
  const lost=sample(1,null),h=update(solver,lost)[0];
  assert(h.inferred.every(Boolean));assert(h.confidence<.20);assert(h.contacts.every(e=>e.phase==='release'));
  assert(lost.frame.usable.slice(511,532).every(v=>!v));
  assert.equal(update(solver,sample(4,null))[0],null);
  update(solver,sample(5));const cut=sample(6,null,null,{segment_id:2});
  assert.equal(update(solver,cut)[0],null);
  update(solver,sample(7));const close=sample(8,null);close.p[16]=v(.012,0,0);
  assert.equal(update(solver,close)[0],null);
  solver.reset();assert.deepEqual(update(solver,sample(9,null)),[null,null]);
});

test('bilateral tracker swap is corrected only under independent wrist support',()=>{
  const a=move(rawHand(0),.23,0,.11),b=move(rawHand(1),-.23,0,-.08),s=sample(0,b,a);
  s.p[15]=a[0].clone();s.p[16]=b[0].clone();
  // The original projection placed the mislabeled hand depth at its input wrist.
  for(const p of s.p.slice(511,532))p.z+=.19;
  for(const p of s.p.slice(532,553))p.z-=.19;
  const h=update(createHandReconstructor(),s);
  assert(h.every(h=>h.reassigned));assert.equal(h[0].sourceSide,'right');
  assert(Math.abs(h[0].points[0][0]-.23)<1e-7);assert(Math.abs(h[0].points[0][2]-.11)<1e-7);
});

test('an archived solution keeps exact joint coordinates and directional contacts use 3D support',()=>{
  const solver=createHandReconstructor(),a=rawHand();
  const s=packageSample(0,a,null),pad=a[7].clone().lerp(a[8],.65),radius=.08*(13.3/64.05)*.48;
  const depth=pad.z-.83*radius+.001;
  [[10,-.012,-.012],[67,.017,-.012],[297,0,.022]].forEach(([index,x,y])=>
    addDepth(s,33+index,v(pad.x+x,pad.y+y,depth)));
  addDepth(s,33+1,v(0,0,depth));
  const h=update(solver,s)[0];
  assert.deepEqual(h.points,s.frame.hand_motion[0].points);
  assert.deepEqual(h.roll,s.frame.hand_motion[0].roll);
  const event=h.contacts.find(e=>e.digit===1 && e.target==='forehead');
  assert(event);assert.equal(event.phase,'onset');assert(h.padNormals[1][2]<-.99);
  assert.equal(event.face,'surface');assert.equal(event.phalanx,2);assert(event.estimated);
  const next=packageSample(1,a,null);
  assert(update(solver,next)[0].contacts.some(e=>e.phase==='release' && e.target==='forehead'));
  const lacking=structuredClone(s.frame);lacking.native_xyz=lacking.native_xyz.map(p=>p && [p[0],p[1],null]);
  assert(!createHandReconstructor().update(lacking,s.p)[0].contacts.length);
});

test('a supported fingertip slides on a moving contralateral forearm in surface coordinates',()=>{
  const solver=createHandReconstructor();
  function support(i,relative,translate) {
    const a=move(rawHand(),relative+translate,0,0), s=packageSample(i,a,null);
    const pad=a[7].clone().lerp(a[8],.65),x=-.2+translate,length=.40;
    const t=(pad.x-x)/length,radius=length*(.135-.055*t),depth=pad.z-radius-.006;
    addDepth(s,14,v(x,pad.y,depth));addDepth(s,16,v(x+length,pad.y,depth));return s;
  }
  const onset=update(solver,support(0,0,0))[0].contacts.find(e=>e.digit===1 && e.target==='right-forearm');
  assert(onset);assert.equal(onset.phase,'onset');
  const hold=update(solver,support(1,0,.02))[0].contacts.find(e=>e.digit===1 && e.target==='right-forearm');
  assert.equal(hold.phase,'hold');assert(hold.arcLength<1e-7);
  const slide=update(solver,support(2,.012,.02))[0].contacts.find(e=>e.digit===1 && e.target==='right-forearm');
  assert(slide.sliding);assert(Math.abs(slide.arcLength-.012)<1e-7);assert(slide.slide[0]>0);
});

test('crossed fingers preserve observed identities and retain their depth order while ambiguous',()=>{
  const solver=createHandReconstructor(),a=rawHand();
  a[7]=v(-.012,.145,.015);a[8]=v(-.02,.16,.015);
  a[11]=v(.06,.145,-.016);a[12]=v(.08,.16,-.016);
  const first=update(solver,packageSample(0,a,null))[0].crossings.find(c=>c.digits.join()==='1,2');
  assert.equal(first.front,1);
  const flat=a.map(p=>v(p.x,p.y,0)),h=update(solver,packageSample(1,flat,null))[0];
  const f=h.crossings.find(c=>c.digits.join()==='1,2');
  assert.equal(f.front,1);assert.equal(f.source,'trajectory');assert.deepEqual(h.points,flat.map(p=>p.toArray()));
  const reset=update(solver,packageSample(20,flat,null))[0].crossings.find(c=>c.digits.join()==='1,2');
  assert.equal(reset.front,null);
});

test('batch contact onset and release survive seeking and receive a directional pad normal',()=>{
  const a=rawHand(),s=packageSample(12,a,null),parent=s.frame.hand_motion[0];
  const e={digit:0,otherDigit:1,target:'self',kind:'lateral',phase:'onset',gap:-.0012};
  parent.contacts=[e];parent.pressure=[.39,.39,0,0,0];
  const solver=createHandReconstructor(),result=update(solver,s)[0],touch=result.contacts.find(c=>c.target==='self');
  for(const k of Object.keys(e))assert.equal(touch[k],e[k]);
  assert.equal(touch.source,'package');assert.deepEqual(result.pressure,parent.pressure);
  assert(Math.abs(magnitude(result.padNormals[0])-1)<1e-7);
  assert.deepEqual(result.padNormals[1],result.padNormals[0].map(x=>-x));
  const end=packageSample(13,a,null);end.frame.hand_motion[0].contacts=[{...e,phase:'release'}];
  assert.equal(update(solver,end)[0].contacts.find(c=>c.target==='self').phase,'release');
});

test('a supported index is assigned to the opposite palm region and named surface',()=>{
  const right=rawHand(1),base=rawHand(),pad=base[7].clone().lerp(base[8],.65);
  // A small point inside the right palm triangle between wrist, middle and ring.
  const surface=right[9].clone().multiplyScalar(.26).addScaledVector(right[13],.26);
  const desired=surface.clone().add(v(0,0,.032*.30+.08*(13.3/64.05)*.48*.83-.001));
  const left=base.map(p=>p.clone().add(desired).sub(pad));
  const result=update(createHandReconstructor(),packageSample(0,left,right))[0];
  const event=result.contacts.find(e=>e.digit===1 && e.target==='right-hand');
  assert(event);assert.equal(event.kind,'palm');assert.equal(event.face,'dorsal');
  assert.equal(event.otherDigit,null);assert.equal(event.phalanx,2);assert.equal(event.local.length,2);
  assert(result.pressure[1]>0);assert(result.padNormals[1][2]<-.99);
});

test('authored joints preserve generated trajectories exactly and keep the original nail direction',()=>{
  const a=rawHand(),normals=a.map(()=>[0,0,1]);
  const s=sample(0,a,null,{hand_pose_source:'manus-authored',hand_dorsals:[normals,null]});
  const h=update(createHandReconstructor(),s)[0];
  assert.deepEqual(h.points,a.map(p=>p.toArray()));assert.equal(h.solver,'authored-landmarks');
  assert.deepEqual(h.authoredDorsals,normals);
});
