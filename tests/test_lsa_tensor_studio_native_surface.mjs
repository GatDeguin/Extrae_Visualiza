import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {BufferAttribute} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/vendor/three.core.min.js';
import {bindNativeSurface,nativeSurfaceWeights} from '../visualization_tools/lsa_tensor_studio/web/manus-estudio/native-surface.js';

const assets=new URL('../visualization_tools/lsa_tensor_studio/web/manus-estudio/assets/',import.meta.url);
for(const [name,expected] of [['avatar',45],['avatar-female',45],['left',11],['right',11]]){
  test('la piel '+name+' tiene deltas reversibles para su propio GLB',()=>{
    const bytes=readFileSync(new URL(name+'.glb',assets));
    const table=readFileSync(new URL(name+'.surface.bin',assets));
    const buffer=table.buffer.slice(table.byteOffset,table.byteOffset+table.byteLength);
    const header=JSON.parse(table.subarray(4,4+table.readUInt32LE(0)));
    assert.equal(header.source,createHash('sha256').update(bytes).digest('hex'));
    assert.equal(header.channels.length,expected);
    const jsonLength=bytes.readUInt32LE(12), doc=JSON.parse(bytes.subarray(20,20+jsonLength));
    const primitive=doc.meshes[doc.nodes.find(node=>node.name===header.mesh).mesh].primitives[0];
    function attribute(semantic){
      const info=doc.accessors[primitive.attributes[semantic]],view=doc.bufferViews[info.bufferView];
      assert.equal(info.componentType,5126);
      assert.equal(info.count,header.vertices);
      const start=28+jsonLength+(view.byteOffset??0)+(info.byteOffset??0);
      return new BufferAttribute(new Float32Array(bytes.buffer.slice(bytes.byteOffset+start,bytes.byteOffset+start+12*info.count)),3);
    }
    const position=attribute('POSITION'),normal=attribute('NORMAL');
    const p=position.array.slice(),n=normal.array.slice();
    const apply=bindNativeSurface({name:header.mesh,geometry:{attributes:{position,normal}}},buffer);
    for(const [channel] of header.channels){
      apply({[channel]:1});
      assert.ok(position.array.some((x,i)=>Math.abs(x-p[i])>1e-5),channel);
      assert.ok(normal.array.some((x,i)=>Math.abs(x-n[i])>.001),channel);
    }
    const weights=Object.fromEntries(header.channels.map(([channel])=>[channel,.64]));
    apply(weights);
    const version=position.version;
    apply(weights);
    assert.equal(position.version,version,'un cuadro repetido vuelve a subir los vértices');
    assert.ok(position.updateRanges.length && position.updateRanges.every(r=>r.start+r.count<=p.length));
    apply({});
    assert.deepEqual(position.array,p);
    assert.deepEqual(normal.array,n);
  });
}

test('la cara requiere observaciones con soporte y las manos se pueden editar por separado',()=>{
  const f={width:640,height:480,usable:Array(553).fill(true),xy:Array(553).fill([.5,.5]),
    face_expression:{mouthPucker:.7,mouthPressLeft:.6,mouthPressRight:.4,cheekPuff:.8}};
  const hands=[null,{opposition:.8,pulp:[.5,0,0,0,0]}];
  const w=nativeSurfaceWeights(f,hands);
  assert.equal(w.pucker,.7);assert.equal(w.press,.5);assert.equal(w.cheek,.8);
  assert.equal(w['pulp0.R'],.5);assert.equal(w['pulp0.L'],undefined);
  f.usable[33+13]=false;f.usable[33+234]=false;
  assert.equal(nativeSurfaceWeights(f,hands).pucker,undefined);
  assert.equal(nativeSurfaceWeights(f,hands).cheek,undefined);
  assert.equal(nativeSurfaceWeights({...f,time_valid:false},hands).press,undefined);
});
