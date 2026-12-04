import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {Scene,Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';
import {armSection,bodyFrame,bodyProportions,carpalDirection,cervicalCurve,elbowKinematics,footSkin,handClosure,
  legRelief,plantedFoot,shoeCollar,shoulderGirdle,spineSection,trouserYoke,wristSection} from '../visualization_tools/lsa_tensor_studio/web/body-anatomy.js';
import {dentalArc,eyeSample,facialTissue,globeDepth,headEnvelope} from '../visualization_tools/lsa_tensor_studio/web/face-anatomy.js';
import {attachBlenderAnatomy,createRig,fitBlenderArm,poseBody,poseFace,projectFrame,sampleFaceOpening} from '../visualization_tools/lsa_tensor_studio/web/model3d.js';
import {DIGIT_PARTS,mountBlenderDeformer,readBlenderDetails} from '../visualization_tools/lsa_tensor_studio/web/avatar-blender.js';
import {demoFrame} from '../pages/frames.mjs';

const v=(x=0,y=0,z=0)=>new Vector3(x,y,z);
const chest=bodyFrame(v(1),v(0,1)), near=(a,b)=>assert(Math.abs(a-b)<1e-7,`${a} versus ${b}`);
const pose={center:v(),across:v(1),axis:v(0,0,1),tangent:v(0,1)};

test('cervical segments curve in profile, distribute turn and soften extension between captures',()=>{
  const turn=bodyFrame(v(.7,0,-.7),v(.08,1,.12));
  const curve=cervicalCurve(v(),v(0,.42,-.05),chest,turn,1);
  const a=curve.at(0),b=curve.at(.5),c=curve.at(1);
  near(a.center.length(),0);
  assert(b.center.distanceTo(a.center.clone().lerp(c.center,.5))>.001);
  assert(a.across.dot(b.across)>a.across.dot(c.across));
  assert(b.warp(-.07,.07).length()>b.warp(.07,.07).length());
  const long=cervicalCurve(v(),v(0,.85,-.05),chest,turn,1,curve.neutral);
  assert(long.at(1).center.length()-c.center.length()<.066);
  assert.equal(cervicalCurve(v(),null,chest,turn,1),null);
});

test('hip, thorax and lateral scapulae follow their own axes and the active arm',()=>{
  const hips=bodyFrame(v(.7,0,.7),v(0,1)), g=[shoulderGirdle(v(),v(-.5,.4,.7),chest,0),shoulderGirdle(v(),v(0,-1),chest,1)];
  const take=t=>spineSection(t,v(0,1),v(0,1.1),v(),chest,hips,1,.76,g);
  assert(take(1).across.clone().normalize().dot(hips.x)>.999);
  assert(take(.14).across.dot(chest.x)>.999);
  assert(take(.20).warp(.44,.12).length()>take(.20).warp(-.44,.12).length()+.02);
  const p=bodyProportions({shoulderSpan:.4,hipSpan:.28,torsoLength:.48,upperArm:[.31,.27],forearm:[.25,.23]},2,.6);
  near(p.hip,1.4); near(p.trunk,2.4); assert(p.armGirth[0]>p.armGirth[1]);
  near(bodyProportions(null,1,.56).hip,.56);
});

test('two carpal rotations follow diagonal flexion and preserve the final shared wrist position',()=>{
  const palm={along:v(.32,.48,.815).normalize(),across:v(1),normal:v(0,0,1),width:.16};
  const cuff=carpalDirection(v(0,1),palm);
  assert(cuff.z>0 && cuff.x>0); assert(cuff.angleTo(v(0,1))<palm.along.angleTo(v(0,1)));
  const arm={levels:[.38,1,1.4,1.8,1.9,2],wristRadii:[.04,.03],sync(){}};
  const details={arm}, joints=[v(0,-1),v(),v(0,1)];
  const end=fitBlenderArm(details,joints,1,null,palm,[.25,.18],0,{side:1});
  assert(end.tangent.distanceTo(cuff)<1e-7); near(end.center.distanceTo(joints[2]),0);
  assert.equal(carpalDirection(v(0,1),null).distanceTo(v(0,1)),0);
});

test('arm relief separates muscle groups, radius and ulna under forearm turn and hand closure',()=>{
  const joints=[v(0,-1),v(),v(0,0,1)];
  const skin=(level,turn,grip)=>armSection(pose,level,joints,1,turn,{side:1,grip,radialSign:1},false);
  assert(skin(.62,0,0).warp(0,.06).z>skin(.62,0,0).warp(0,-.06).length());
  assert(skin(1.72,0,0).warp(-.05,0).length()>skin(1.72,1.4,0).warp(-.05,0).length());
  assert(skin(1.3,0,1).warp(0,.06).length()>skin(1.3,0,0).warp(0,.06).length());
  const hand=[]; hand[5]=v();hand[6]=v(0,1);hand[7]=v(0,2);
  near(handClosure(hand,0),0);hand[7]=v(0,1,1);assert(handClosure(hand,0)>.8);
});

test('the distal forearm surface follows its centreline up to the cuff on both sides',()=>{
  const from=v(0,1), start=1.72, reach=2-start, delta=1e-5;
  for(const side of [-1,1]){
    const to=v(side*.32, .66, .55).normalize();
    const sample=t=>wristSection({...pose,center:v(0,t)},t,from,to,reach,start);
    for(const t of [start+.001,1.8,1.9,1.99,2-delta]){
      const s=sample(t),derivative=sample(t+delta).center.sub(sample(t-delta).center).normalize();
      assert(s.tangent.dot(derivative)>.999999);
      near(s.tangent.dot(s.across),0);near(s.tangent.dot(s.axis),0);
    }
    near(sample(2).center.distanceTo(v(0,2)),0);near(sample(2).tangent.distanceTo(to),0);
    // With the radial axis parallel to the forearm the old projection lost
    // its reference and the wrist snapped back to neutral.
    const deviated=carpalDirection(from,{along:v(side,0),across:v(0,-side)});
    assert(deviated.x*side>.20);
  }
});

test('elbow hinge persists in extension and lid closure has a separate clock from gaze',()=>{
  const history={}, a=v(0,1), b=v();
  const flex=elbowKinematics(history,[a,b,v(0,-.35,.8)],chest,0,0,'a');
  const extended=elbowKinematics(history,[a,b,v(.07,-1,.005)],chest,0,33000,'a');
  assert(extended.axis.dot(flex.axis)>.99);assert(Math.abs(extended.carry)>.003);
  const eye={}, iris=[.04,.01,.18];
  eyeSample(eye,iris,0,'a',true);
  assert.deepEqual(eyeSample(eye,null,60000,'a',true).gaze,iris);
  assert.equal(eyeSample(eye,null,80000,'a',true).gaze,null);
  assert.equal(eyeSample(eye,null,30000,'b',true).gaze,null);
});

test('mandible depth, asymmetric cheek and brow volumes are confined to shaded vertices',()=>{
  const observed=[];
  for (const [i,p] of [[2,v(0,.1)],[152,v(0,-.58,.15)],[454,v(.5,.2,-.25)],[234,v(-.5,.2,-.25)],
    [327,v(.15,.1,.12)],[291,v(.20,.07,.09)],[425,v(.30,.10,.32)],
    [336,v(.1,.48)],[300,v(.35,.40)],[386,v(.23,.27)],[337,v(.12,.59)],[298,v(.32,.57)]]) observed[i]=p;
  const before=observed.map(p=>p?.clone());
  const inferred=facialTissue(observed,chest,1);
  const tissue=facialTissue(observed,chest,1,{jawOpen:.95,jawForward:.22,cheekPuff:.72,browOuterUpLeft:.5});
  assert(tissue.jaw>inferred.jaw && tissue.face[152].z>observed[152].z);
  assert(tissue.face[425].z>observed[425].z);
  assert(tissue.face[337].z!==observed[337].z && tissue.face[298].z!==observed[298].z);
  assert.equal(tissue.face[205],undefined);
  assert.deepEqual(observed,before);
});

test('skull and ears remain stable across jaw opening, eyes and teeth have separate supports',()=>{
  const face=[];face[10]=v(0,.58);face[2]=v(0,-.12,.11);face[454]=v(.5,.08,-.3);
  face[234]=v(-.5,.08,-.3);face[168]=v(0,.2,.05);
  const closed=headEnvelope(face,chest,1,1.1);face[152]=v(0,-.85,.06);
  const open=headEnvelope(face,chest,1,1.43);
  near(open.ears[0].distanceTo(closed.ears[0]),0);near(open.radii.distanceTo(closed.radii),0);
  const mouth=sampleFaceOpening([v(-.2),v(0,.10),v(.2),v(0,-.10)],2,v(0,1));
  const arc=dentalArc(mouth,mouth.columns[12],{maxilla:v(0,.20)},1,false);
  assert(arc && arc.lo<arc.hi);
  assert.equal(dentalArc(mouth,mouth.columns[0],{maxilla:v(0,.20)},1,false),null);
  assert(globeDepth(mouth,v())>globeDepth(mouth,v(.20,0)));
  assert(globeDepth(mouth,v(0,.05))<globeDepth(mouth,v()));
});

test('leg sections distinguish patella, posterior calf, Achilles and both ankle bones',()=>{
  assert(legRelief(.95,0,1,0,.9)>legRelief(.95,0,-1,0,.9));
  assert(legRelief(1.39,0,-1,0,0)>legRelief(1.39,0,1,0,0));
  assert(legRelief(1.82,0,-1,0,0)>legRelief(1.82,0,1,0,0));
  near(legRelief(1.92,1,.1,0,0),legRelief(1.92,-1,.1,1,0));
  const foot=footSkin(v(),v(0,0,1),v(0,.30,.19),v(1),0,13,20);
  assert.equal(foot.length,260);
  const width=(row)=>foot[row*20+5].distanceTo(foot[row*20+15]);
  assert(width(9)>width(4));assert(foot[5*20+13].y>foot[5*20+7].y);
  assert.deepEqual(footSkin(null,v(),v(),v(1),0,13,20),[]);
});

test('a planted foot suppresses subpixel drift and releases immediately on lift, seek or occlusion',()=>{
  const points=[], memory={};
  for (const side of [0,1]) {points[27+side]=v(side,.14,.07);points[29+side]=v(side);points[31+side]=v(side,0,.28);}
  const step=(i)=>plantedFoot(memory,points,0,1,i*33333,'clip');
  for(let i=0;i<5;i++) {points[29].x+=.001;points[31].x+=.001;step(i);}
  assert(memory.anchor); const locked=memory.anchor[0].clone();
  points[29].x+=.002;points[31].x+=.002;near(step(5).heel.distanceTo(locked),0);
  points[29].y=.15;const lift=step(6);assert.equal(lift.heel,points[29]);assert.equal(memory.anchor,null);
  near(lift.toe.x,locked.x);assert.equal(lift.forefootSupport,1);
  const hinged=footSkin(lift.heel,lift.toe,points[27],v(1),0,13,20,1);
  const rigid=footSkin(lift.heel,lift.toe,points[27],v(1),0,13,20,0);
  assert(hinged[9*20].y < rigid[9*20].y);
  points[29].y=0;assert.equal(step(0).heel,points[29]);points[32]=null;
  step(1);assert.equal(memory.result,undefined);
});

test('the trouser junction shares the whole thigh rim, and the shoe collar spans the ankle in heel lift',()=>{
  const ankle=v(.09,.21,.04), knee=v(.10,.45,-.18), heel=v(.09,.13,.02),toe=v(.10,0,.32);
  const rim=Array.from({length:18},(_,i)=>v(.28+.12*Math.sin(i*Math.PI/9),-.25,.11*Math.cos(i*Math.PI/9)));
  const yoke=trouserYoke(rim,rim.map(p=>p.clone().add(v(0,-.055,.01))),v(),chest,1,.73,0,8);
  for(let i=0;i<18;i++)near(yoke[7*18+i].distanceTo(rim[i]),0);
  const boot=shoeCollar(ankle,knee,heel,toe,chest.x,1,6,18);
  assert.equal(boot.length,108);
  const ringCenter=(start)=>boot.slice(start,start+18).reduce((a,b)=>a.add(b),v()).divideScalar(18);
  assert(ringCenter(0).distanceTo(knee)<ankle.distanceTo(knee));
  assert(ringCenter(90).distanceTo(heel)<ankle.distanceTo(heel));
});

test('the public example poses finite authored surfaces and switches the hair and partial-body layers',async()=>{
  const canonical=JSON.parse(await readFile(new URL('../pages/canonical-face.json',import.meta.url)));
  const bytes=await readFile(new URL('../visualization_tools/lsa_tensor_studio/web/assets/avatar-blender.glb',import.meta.url));
  const parts=await readBlenderDetails(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  const rig=createRig(new Scene());
  attachBlenderAnatomy(rig,parts,mountBlenderDeformer,DIGIT_PARTS);
  for(const [i,time] of [0,.08,.16].entries()) {
    const frame=demoFrame(canonical,time), {positions}=projectFrame(frame,'avatar');
    const face=poseFace(rig,positions,true,i===1,frame);
    poseBody(rig,positions,face,frame,i===1 ? .54 : 1);
    assert.equal(rig.bun.visible,i===1);
    assert(rig.eyes.every(eye=>eye.group.visible));
    assert(rig.pelvisShape.surface.visible && !rig.limbs[2].foot.surface.visible);
    for(const part of [rig.blenderAnatomy.neck,rig.blenderAnatomy.torso,rig.blenderAnatomy.arms[0].sleeve,rig.blenderAnatomy.arms[0].arm]) {
      assert(part.object.visible);
      assert(part.object.geometry.attributes.position.array.every(Number.isFinite));
    }
  }
});
