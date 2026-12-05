import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {scaleReference} from '../visualization_tools/lsa_tensor_studio/web/anthropometry.js';
import {sectionEdges} from '../visualization_tools/lsa_tensor_studio/web/hand-optics.js';
import {profileFromFrame,validateProfile,applyProfile} from '../pages/profiles.mjs';
import {createPoseDerivatives} from '../visualization_tools/lsa_tensor_studio/web/pose-derivatives.js';
import {projectFrame} from '../visualization_tools/lsa_tensor_studio/web/model3d.js';
import {createPoseLibrary} from '../pages/manus-poses.mjs';
import {demoFrame} from '../pages/frames.mjs';
import {matchVideo,readVideoManifest} from '../pages/repos-train.mjs';
const json=name=>JSON.parse(readFileSync(new URL('../pages/'+name,import.meta.url)));
test('la referencia se mide en el plano original y rechaza marcas degeneradas',()=>{
  const r=scaleReference([.1,.5],[.3,.5],1000,500,100);
  assert(Math.abs(r.mm_per_image_height-250)<1e-6);assert.equal(scaleReference([0,0],[0,0],640,480,12),null);
});
test('dos bordes con contraste permiten medir un dedo, un fondo uniforme no',()=>{
  const strip=Array.from({length:49},(_,i)=>i>=17&&i<=30?[140,15,22]:[70,-2,-14]);
  const s=sectionEdges(strip);assert(s.quality>.7 && s.lo>15 && s.hi<33);
  assert.equal(sectionEdges(Array(49).fill([150,10,20])),null);
});
test('el perfil se transfiere entre tomas sin modificar los puntos observados',()=>{
  const pose=createPoseLibrary(json('manus-poses.json')),source=demoFrame(json('canonical-face.json'),1,pose);
  source.segment_id=1;
  const raw=JSON.stringify(source.xy),d=createPoseDerivatives().update(source,projectFrame(source,'avatar').positions);
  const prof=validateProfile(profileFromFrame({...source,avatar_derivative:d}));
  assert.equal(applyProfile(prof,d.anthropometry).profile_source,'imported');
  assert.equal(raw,JSON.stringify(source.xy));
  assert.throws(()=>validateProfile({hands:[{width:10000},null]}));
  const body=demoFrame(json('canonical-face.json'),1,pose,'stance');assert(body.usable.slice(25,33).every(Boolean));
});
test('ambas vistas reutilizan la muestra preparada y un cambio de fuente reinicia las medidas',()=>{
  const face=json('canonical-face.json'), source=demoFrame(face,1);
  const raw=structuredClone(source), solver=createPoseDerivatives();
  let profiles=0;
  const profile=measurements=>({...measurements,serial:++profiles});
  const first=solver.prepare(source,'A',profile);
  assert.deepEqual(source,raw);
  assert.equal(first.anthropometry.serial,1);
  assert.strictEqual(solver.prepare(source,'A',profile),first);
  assert.strictEqual(solver.prepare(first,'A',profile),first);
  const second=solver.prepare(source,'B',profile);
  assert.equal(second.anthropometry.serial,2);
  assert.deepEqual(second.avatar_derivative.hands,first.avatar_derivative.hands);
  assert.equal(solver.prepare(null,'B'),null);
  const archived=solver.prepare({...source,avatar_derivative:first.avatar_derivative},'C',profile);
  assert.strictEqual(archived.avatar_derivative,first.avatar_derivative);
  assert.strictEqual(archived.anthropometry,first.anthropometry);
  assert.equal(profiles,2);
});

test('repos_train conserva partición y huella, y rechaza otro contenido del mismo tamaño',async()=>{
  const blob=new Blob(['abc']),sha='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const row={dataset:'lsa64',split:'dev',id:'001_007_003',signer:7,revision:'3d96957e4931dede612558a0712c47e7f507357a',files:{video:{bytes:3,sha256:sha}}};
  assert.equal((await matchVideo(readVideoManifest(JSON.stringify(row)),blob)).split,'dev');
  await assert.rejects(matchVideo([row],new Blob(['abd'])));assert.throws(()=>readVideoManifest(JSON.stringify({...row,split:'train'})));
});
