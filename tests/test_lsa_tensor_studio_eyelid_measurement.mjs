import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Euler,Vector3} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {capturePose,validCapture} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/lsa-capture.js';
import {initialState,parsePoseFile,poseDocument} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/studio-session.js';
import {projectFrame} from '../visualization_tools/lsa_tensor_studio/web/pose-derivatives.js';
import {facialTissue} from '../visualization_tools/lsa_tensor_studio/web/face-anatomy.js';

const canonical=JSON.parse(readFileSync(new URL('../pages/canonical-face.json',import.meta.url)));
function frameFrom(rotation,edit=()=>{}) {
  const points=canonical.map(xyz=>new Vector3(...xyz));
  edit(points);
  const frame={width:960,height:720,sample_aspect_num:9,sample_aspect_den:8,roi:[120,0,840,720],
    xy:Array(553).fill(null),usable:Array(553).fill(false),native_xyz:Array(553).fill(null),native_valid:Array(553).fill(null)};
  for(const [i,p] of points.entries()){
    const {x,y,z}=p.multiplyScalar(.018).applyEuler(rotation);
    const id=33+i;
    frame.xy[id]=[.53+x/1.5,.48-y];
    frame.native_xyz[id]=[...frame.xy[id],-.25-z/1.125];
    frame.usable[id]=true;
    frame.native_valid[id]=[true,true,true];
  }
  return frame;
}
function avatar(frame,applyTissue=true) {
  const projected=projectFrame(frame,'avatar').positions.slice(33,511);
  const x=projected[263].clone().sub(projected[33]).normalize();
  const up=projected[10].clone().sub(projected[2] || projected[152]);
  const z=x.clone().cross(up).normalize(),y=z.clone().cross(x).normalize();
  const width=projected[454].distanceTo(projected[234]);
  const f=applyTissue ? facialTissue(projected,{x,y,z},width,frame.face_expression).face : projected;
  const left=f[263].clone().lerp(f[362],.5), right=f[33].clone().lerp(f[133],.5);
  const aperture=(a,b)=>Math.max(0,f[a].clone().sub(f[b]).dot(y)/left.distanceTo(right));
  return {L:aperture(386,374),R:aperture(159,145)};
}
function near(a,b){assert.ok(Math.abs(a-b)<1e-12,`${a} ≠ ${b}`);}

test('el tamaño ocular sigue los márgenes de Avatar 3D tras girar la cabeza, con ROI y Z saturada',()=>{
  for(const rotation of [new Euler(), new Euler(.46,-.62,.32),new Euler(-.31,.83,1.7)]){
    const frame=frameFrom(rotation,p=>{p[386].lerp(p[374],.38);p[159].y+=.12;});
    // The renderer clamps each depth relative to the temples, before taking differences.
    frame.native_xyz[33+374][2]-=2;
    const before=structuredClone(frame), expected=avatar(frame), observed=capturePose(frame);
    near(observed.eyelidAperture.L,expected.L);
    near(observed.eyelidAperture.R,expected.R);
    assert.deepEqual(frame,before);
    const delta=1e-5;
    frame.xy[33+159][1]-=delta;
    const moved=capturePose(frame);
    near(moved.eyelidAperture.L,expected.L);
    near(moved.eyelidAperture.R,avatar(frame).R);
    assert.notEqual(moved.eyelidAperture.R,expected.R);
  }
});

test('el denominador incluye la corrección de profundidad del tejido si alcanza un canto',()=>{
  const frame=frameFrom(new Euler(.21,-.62,.29),p=>{
    p[362].y=p[2].y-10;
    p[362].z-=4;
  });
  frame.face_expression={jawOpen:.91,jawForward:.8,eyeBlinkLeft:0,eyeBlinkRight:.83};
  const expected=avatar(frame),raw=avatar(frame,false),c=capturePose(frame);
  assert.ok(Math.abs(expected.L-raw.L)>1e-6);
  near(c.eyelidAperture.L,expected.L);
  near(c.eyelidAperture.R,expected.R);
  assert.deepEqual(c.blendshapes,frame.face_expression);
  assert.equal(c.faceMotion.eyeBlinkLeft,0);
  near(c.face.blink,.415);
});

test('cada máscara ocular retira sólo su observación y un cierre observado vale cero',()=>{
  const frame=frameFrom(new Euler(.1,-.4,.25),p=>p[386].copy(p[374]));
  const closed=capturePose(frame);
  assert.equal(closed.eyelidAperture.L,0);
  for(const axis of [0,1,2]){
    const bad=structuredClone(frame);
    bad.native_valid[33+145][axis]=false;
    bad.native_xyz[33+145][axis]=12345;
    assert.deepEqual(capturePose(bad).eyelidAperture,{L:0});
  }
  frame.usable[33+386]=false;
  assert.deepEqual(capturePose(frame).eyelidAperture,{R:closed.eyelidAperture.R});
  frame.usable[33+133]=false;
  assert.equal(capturePose(frame).eyelidAperture,undefined);
});

test('una cara plana conserva sus dos aberturas y una cara interpolada no acredita observación',()=>{
  const frame=frameFrom(new Euler(.19,-.34,.87));
  for(const mask of frame.native_valid) if(mask) mask[2]=false;
  frame.usable[33+2]=false; // Avatar 3D usa el mentón para su vertical de respaldo.
  const actual=capturePose(frame).eyelidAperture,expected=avatar(frame);
  near(actual.L,expected.L);near(actual.R,expected.R);
  delete frame.native_valid;
  for(const point of frame.native_xyz) if(point) point[2]=null;
  assert.deepEqual(capturePose(frame).eyelidAperture,actual);
  frame.interpolated=true;
  assert.equal(capturePose(frame).eyelidAperture,undefined);
});

test('el JSON de pose conserva cada lado, ceros y archivos anteriores al campo opcional',()=>{
  const c=capturePose(frameFrom(new Euler())),state=initialState();
  for(const aperture of [c.eyelidAperture,{R:0},undefined]){
    const capture={...c,eyelidAperture:aperture};
    const doc=JSON.parse(JSON.stringify(poseDocument({...state,capture},'female',null)));
    assert.deepEqual(parsePoseFile(doc,state,'female').state.capture.eyelidAperture,aperture);
  }
  for(const value of [null,[],{},{L:NaN},{R:-.001},{L:1.01},{Left:0},{R:.1,L:null}]){
    assert.equal(validCapture({...c,eyelidAperture:value}),false);
  }
});
