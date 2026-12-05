import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {capturedSurfaceCues} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/capture-surface.js';
import {createAvatarRig} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/avatar-rig.js';
import {capturePose} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/lsa-capture.js';

test('el giro distal nativo respeta el eje, las máscaras, la lateralidad y los datos de pose',()=>{
  const f={width:640,height:480,xy:Array(553).fill(null),usable:Array(553).fill(false),native_xyz:Array(553).fill(null)};
  const pts=Array.from({length:21},(_,i)=>[.5+.04*(i%5),.54-.02*i,.015*i]);
  for(const [j,p] of pts.entries()){const i=511+j;f.native_xyz[i]=p;f.usable[i]=true;f.xy[i]=p.slice(0,2);}
  const h={points:pts,inferred:Array(21).fill(false),sourceSide:'left',reassigned:false,roll:[9,-9,9,-9,9],opposition:.6};
  f.avatar_derivative={hands:[h,null]};
  const cues=capturedSurfaceCues(f,'left');
  assert.deepEqual(cues.roll,[.52,-.40,.34,-.38,.47]);
  const capture=capturePose(f),rig=createAvatarRig(T),state={pose:'neutral',capture,autoBlink:false};
  const xyz=()=>rig.names.map(id=>rig.getJointWorld(id));
  const tips=()=>['thumb','index','middle','ring','pinky'].map(d=>{
    const id=d+'3.L';return new T.Vector3(...rig.rest.get(id).end).applyMatrix4(rig.getSkinMatrix(id));
  });
  rig.apply(state);const centers=xyz(),end=tips(),before=rig.bones['thumb3.L'].quaternion.clone();
  const doc=JSON.stringify(capture);
  rig.apply({...state,handSurfaceFrame:f});assert.match(rig.surfaceStatus,/izq. 5\/5/);
  assert.ok(Math.abs(before.angleTo(rig.bones['thumb3.L'].quaternion)-.52)<1e-7);
  assert.ok(xyz().every((p,i)=>p.distanceTo(centers[i])<1e-10));
  assert.ok(tips().every((p,i)=>p.distanceTo(end[i])<1e-10));
  rig.apply(state);assert.ok(before.angleTo(rig.bones['thumb3.L'].quaternion)<1e-7);assert.equal(JSON.stringify(capture),doc);
  h.inferred[8]=true;assert.equal(capturedSurfaceCues(f,'left').roll[1],null);
  f.native_valid=Array.from({length:553},()=>[true,true,true]);f.native_valid[512][1]=false;
  assert.equal(capturedSurfaceCues(f,'left').opposition,null);
  h.reassigned=true;assert.equal(capturedSurfaceCues(f,'left'),null);
  h.reassigned=false;h.sourceSide='right';assert.equal(capturedSurfaceCues(f,'left'),null);
});
