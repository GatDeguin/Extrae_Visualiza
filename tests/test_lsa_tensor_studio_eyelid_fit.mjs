import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {register} from 'node:module';
import * as THREE from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {bindCharacterSurface} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/native-surface.js';
import {facialControlsFromMotion} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/face-motion.js';
import {fitEyelids} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/eyelid-fit.js';

const studio=new URL('../visualization_tools/lsa_tensor_studio/web/manus-estudio/',import.meta.url);
register('data:text/javascript,'+encodeURIComponent(
  'export function resolve(spec,ctx,next){return spec==="three"?{shortCircuit:true,url:'+
  JSON.stringify(new URL('vendor/three.module.min.js',studio).href)+'}:next(spec,ctx)}'
));
globalThis.self=globalThis;
globalThis.createImageBitmap=async()=>({width:1,height:1,close(){}});
const {GLTFLoader}=await import(new URL('vendor/loaders/GLTFLoader.js',studio));

// Central skin margins in bind-space millimetres, from the facial audit.
const anchors={
  female:[[29.12,1653.03,147.19],[29.27,1642.70,146.46]],
  male:[[30.24,1652.63,147.98],[30.63,1644.99,147.05]],
};
async function ocularModel(variant) {
  const name=variant==='female'?'avatar-female':'avatar';
  function asset(suffix) {
    const bytes=readFileSync(new URL('assets/'+name+suffix,studio));
    return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
  }
  const glb=asset('.glb'),source=createHash('sha256').update(new Uint8Array(glb)).digest('hex');
  assert.equal(source,variant==='female'?'ebd116627fd2996e636d637505be78b5fd4c6478b1a919e1ce0bbc0233dd6325':
    '197f3c6ad86cd3051e5e7ca571aa9678958050c2011bfc13f050cbec3b9301e4');
  const {scene}=await new GLTFLoader().parseAsync(glb,'');
  const meshes=[];
  scene.traverse(node=>{if(node.isMesh)meshes.push(node);});
  const skin=scene.getObjectByName('Piel'), pos=skin.geometry.attributes.position;
  function closest([x,y,z],sign) {
    const p=new THREE.Vector3(),anchor=new THREE.Vector3(x*sign,y,z).multiplyScalar(.001);
    let best=Infinity,id;
    for(let i=0;i<pos.count;i++){
      const d=p.fromBufferAttribute(pos,i).distanceToSquared(anchor);
      if(d<best){best=d;id=i;}
    }
    assert.ok(Math.sqrt(best)<.00002);
    return id;
  }
  const lids=[1,-1].map(sign=>anchors[variant].map(a=>closest(a,sign)));
  scene.userData.variant=variant;
  scene.hasFaceSurface=true;
  scene.applySurfaceDetail=bindCharacterSurface(meshes,asset('.surface.bin'),asset('.face.bin'));
  const rig=createAvatarRig(THREE),world=new THREE.Group();
  world.add(scene,rig.root);
  assert.equal(rig.bindScene(scene).missing,0);
  function measure(motion,eyelidAperture,rotation) {
    const face=facialControlsFromMotion(motion);
    const rotations=rotation?{head:rotation.toArray()}:{};
    const capture={face,eyelidAperture,faceMotion:motion,rotations,channels:{},support:[0,478,0,0]};
    rig.apply({pose:'neutral',autoBlink:false,ground:false,capture});
    world.updateMatrixWorld(true);
    const span=rig.getJointWorld('eye.L').distanceTo(rig.getJointWorld('eye.R'));
    function height(i) {
      const p=skin.localToWorld(skin.getVertexPosition(i,new THREE.Vector3()));
      return rig.bones.head.worldToLocal(p).y/span;
    }
    return lids.map(([up,lo])=>height(up)-height(lo));
  }
  // A frontal depth test distinguishes a visible sliver of the globe from
  // skin folds with separate vertices that already occlude the eye.
  function visibleGlobe() {
    const columns=[18,21,24,27,30,33,36,39,42];
    const firstY=1636,step=.25,count=112;
    function depths(mesh) {
      const g=mesh.geometry,base=g.attributes.position,indices=g.index.array;
      const vertices=new Array(base.count);
      for(let i=0;i<base.count;i++){
        if(base.getX(i)<.008||base.getX(i)>.054||base.getY(i)<1.619||base.getY(i)>1.679||base.getZ(i)<.105)continue;
        vertices[i]=mesh.getVertexPosition(i,new THREE.Vector3()).multiplyScalar(1000);
      }
      const grid=columns.map(()=>new Float64Array(count).fill(-Infinity));
      for(let i=0;i<indices.length;i+=3){
        const [a,b,c]=[vertices[indices[i]],vertices[indices[i+1]],vertices[indices[i+2]]];
        if(!a||!b||!c)continue;
        const denom=(b.y-c.y)*(a.x-c.x)+(c.x-b.x)*(a.y-c.y);
        if(Math.abs(denom)<1e-9||denom<0&&mesh.material.side===THREE.FrontSide)continue;
        for(const [k,x] of columns.entries()){
          if(x<Math.min(a.x,b.x,c.x)||x>Math.max(a.x,b.x,c.x))continue;
          const lo=Math.max(0,Math.ceil((Math.min(a.y,b.y,c.y)-firstY)/step));
          const hi=Math.min(count-1,Math.floor((Math.max(a.y,b.y,c.y)-firstY)/step));
          for(let j=lo;j<=hi;j++){
            const y=firstY+j*step;
            const wa=((b.y-c.y)*(x-c.x)+(c.x-b.x)*(y-c.y))/denom;
            const wb=((c.y-a.y)*(x-c.x)+(a.x-c.x)*(y-c.y))/denom;
            if(Math.min(wa,wb,1-wa-wb)<-1e-8)continue;
            grid[k][j]=Math.max(grid[k][j],c.z+wa*(a.z-c.z)+wb*(b.z-c.z));
          }
        }
      }
      return grid;
    }
    const face=depths(skin),eyes=depths(scene.getObjectByName('Ojos'));
    return eyes.map((depth,k)=>step*depth.filter((z,j)=>z>face[k][j]+.02).length);
  }
  function lashGap(side,sharedSkinMorph=false){
    const mesh=scene.getObjectByName('Pestañas');
    const original=mesh.morphTargetInfluences;
    if(sharedSkinMorph){
      mesh.morphTargetInfluences=original.slice();
      for(const name of ['blink','blink.asymmetry'])
        mesh.morphTargetInfluences[mesh.morphTargetDictionary[name]]=skin.morphTargetInfluences[skin.morphTargetDictionary[name]];
    }
    const [up,lo]=side==='L'?[52,37]:[177,162];
    const height=i=>rig.bones.head.worldToLocal(mesh.localToWorld(mesh.getVertexPosition(i,new THREE.Vector3()))).y;
    const mm=(height(up)-height(lo))*1000;
    mesh.morphTargetInfluences=original;
    return mm;
  }
  return {measure,visibleGlobe,lashGap};
}

test('el ajuste palpebral conserva las observaciones, el lado ausente y las formas compatibles',()=>{
  const motion=Object.freeze({eyeBlinkLeft:.3,eyeSquintLeft:.2,eyeWideLeft:.4,eyeBlinkRight:.7});
  for(const [v,aperture] of [['other',{L:.1}],['male',null],['male',{L:NaN,R:Infinity}]]){
    assert.equal(fitEyelids(v,aperture,motion),motion);
  }
  const female=fitEyelids('female',{L:.134,R:NaN},motion);
  assert.equal(female.eyeSquintLeft,.2);assert.equal(female.eyeWideLeft,.4);
  assert.equal(female.eyeBlinkRight,.7);assert.equal(female.eyelashBlinkRight,undefined);
  assert.notEqual(female.eyeBlinkLeft,motion.eyeBlinkLeft);assert.equal(motion.eyeBlinkLeft,.3);
});

function near(actual,expected,epsilon,message){
  assert.ok(Math.abs(actual-expected)<=epsilon,message+' ('+actual+' frente a '+expected+')');
}

for(const variant of ['female','male'])test('abertura, guiño y raíces en la malla '+variant,async(t)=>{
  const {measure,visibleGlobe,lashGap}=await ocularModel(variant);
  const neutral=measure({}),lashRest=lashGap('L');
  const rotation=new THREE.Quaternion().setFromEuler(new THREE.Euler(.31,-.68,.13));
  const expressive={eyeWideLeft:.62,eyeSquintLeft:.28,eyeBlinkLeft:.85,
    eyeSquintRight:.65,eyeBlinkRight:.1,browOuterUpLeft:.7,browInnerUpRight:.35,browDownRight:.42,
    noseSneerLeft:.8,mouthSmileRight:.75,jawOpen:.5,eyeLookDownLeft:.3};
  const targets=[0,.009,.034,.081,.104,.1043,.1046,.1052,.130,.165,.18];
  let maxError=0,maxDeltaError=0;
  for(const motion of [{},expressive,{browInnerUp:.7,browDownLeft:.22,eyeWideRight:1}]){
    let last;
    for(const [i,L] of targets.entries()){
      const R=targets.at(-1-i);
      const actual=measure(motion,{L,R},rotation);
      for(const [eye,target] of [L,R].entries()){
        maxError=Math.max(maxError,Math.abs(actual[eye]-target));
        if(last)maxDeltaError=Math.max(maxDeltaError,Math.abs((actual[eye]-last.actual[eye])-(target-last.target[eye])));
        near(actual[eye],target,.00002,'apertura central rotada');
        near(lashGap(eye?'R':'L'),target*lashRest/neutral[eye],.002,'raíces de las pestañas');
      }
      last={actual,target:[L,R]};
    }
  }
  const fallback=measure(expressive)[1],lashFallback=lashGap('R');
  near(measure(expressive,{L:0})[1],fallback,.000001,'párpado sin medida');
  near(lashGap('R'),lashFallback,.001,'pestañas sin medida');
  const raised={browInnerUp:1,browOuterUpLeft:1};
  measure(raised,{L:0});
  assert.ok(lashGap('L',true)<-2.5);
  near(lashGap('L'),0,.002,'las raíces se tocan con cejas altas');
  const profiles=[];
  for(const motion of [{},raised,{browDownLeft:1}]){
    const closed=measure(motion,{L:0})[0],shut=visibleGlobe();
    const opened=measure(motion,{L:1})[0],wide=visibleGlobe();
    near(closed,0,.00002,'cierre geométrico');
    assert.ok(Math.max(...shut)<=1,'resto periférico del globo en mm: '+shut);
    assert.ok(wide[4]>10&&wide[4]<18&&opened<.30,'apertura máxima del globo');
    near(lashGap('L'),opened*lashRest/neutral[0],.002,'raíces en apertura máxima');
    profiles.push({maxGap:opened,visibleClosedMm:Math.max(...shut),visibleOpenCenterMm:wide[4]});
  }
  assert.ok(maxDeltaError<.00003);
  t.diagnostic(JSON.stringify({variant,neutral,maxError,maxDeltaError,profiles}));
});
