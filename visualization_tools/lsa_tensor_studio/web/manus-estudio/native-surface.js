import {FACE_START, observedXY, sampleAspectRatio} from './h553-observations.js';

const unit=x=>Number.isFinite(x)?Math.max(0,Math.min(1,x)):0;

export function nativeSurfaceWeights(frame,hands) {
  const weights={};
  for(const [i,s] of ['L','R'].entries()){
    const h=hands[i];
    if(!h)continue;
    weights['opposition.'+s]=h.opposition;
    weights['cup.'+s]=h.cup;
    weights['forward.'+s]=h.forward;
    weights['abduct.'+s]=h.abduct;
    for(let d=0;d<5;d++){
      if(d)weights['extensor'+d+'.'+s]=h.extension?.[d-1];
      if(d<3)weights['spread'+d+'.'+s]=h.spread?.[d];
      weights['knuckle'+d+'.'+s]=h.bend?.[d];
      weights['pulp'+d+'.'+s]=h.pulp?.[d];
    }
  }
  if(!frame || frame.interpolated || frame.time_valid===false)return weights;
  const face=i=>observedXY(frame,FACE_START+i), blends=frame.face_expression??{};
  const dist=(a,b)=>Math.hypot((a[0]-b[0])*frame.width/frame.height*sampleAspectRatio(frame),a[1]-b[1]);
  const lips=[61,291,13,14].map(face);
  if(lips.every(Boolean)){
    if(Number.isFinite(blends.mouthPucker)||Number.isFinite(blends.mouthFunnel)){
      weights.pucker=Math.max(unit(blends.mouthPucker),.75*unit(blends.mouthFunnel));
    }else{
      const eyes=[33,263].map(face);
      const span=eyes.every(Boolean)?dist(...eyes):0;
      if(span>1e-5){
        const width=dist(lips[0],lips[1])/span,opening=dist(lips[2],lips[3])/span;
        weights.pucker=.55*unit((.40-width)/.15)*unit(opening/.055);
      }
    }
    weights.press=(unit(blends.mouthPressLeft)+unit(blends.mouthPressRight))/2;
  }
  if(face(234)&&face(454))weights.cheek=unit(blends.cheekPuff);
  return weights;
}

// Offsets baked from the actual variant in micrometres; normal deltas use
// 1/8192 units. Only vertices within the support of a correction are updated.
export function bindNativeSurface(mesh,buffer) {
  const size=new DataView(buffer).getUint32(0,true);
  const header=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,4,size)));
  const {position,normal}=mesh.geometry.attributes;
  if(header.version!==1 || header.mesh!==mesh.name || header.vertices!==position.count ||
      normal.count!==position.count || position.isInterleavedBufferAttribute || normal.isInterleavedBufferAttribute)
    throw Error('El detalle anatómico no corresponde a la malla MANUS.');
  let offset=4+size;
  const used=new Set();
  const channels=header.channels.map(([name,count])=>{
    const data=new Int16Array(buffer,offset,count*7);
    offset+=data.byteLength;
    for(let j=0;j<data.length;j+=7){
      const slot=data[j]&65535;
      if(slot>=header.vertices)throw Error('Índice de piel fuera de la malla.');
      used.add(slot);
    }
    return {name,data,value:0};
  });
  if(offset!==buffer.byteLength)throw Error('Tabla de detalle MANUS incompleta.');
  const slots=Uint16Array.from([...used].sort((a,b)=>a-b));
  const rest=new Float32Array(slots.length*6),ranges=[];
  const p=position.array,n=normal.array;
  for(let j=0;j<slots.length;j++){
    const i=slots[j]*3;
    rest.set(p.subarray(i,i+3),6*j);rest.set(n.subarray(i,i+3),6*j+3);
    const prev=ranges.at(-1);
    if(prev && i-prev.end<=96)prev.end=i+3;
    else ranges.push({start:i,end:i+3});
  }
  return weights=>{
    let changed=false;
    for(const channel of channels){
      const next=unit(weights[channel.name]);
      if(next!==channel.value){changed=true;channel.value=next;}
    }
    if(!changed)return;
    for(let j=0;j<slots.length;j++){
      const i=3*slots[j],r=6*j;
      for(let k=0;k<3;k++){p[i+k]=rest[r+k];n[i+k]=rest[r+3+k];}
    }
    for(const {data,value} of channels){
      if(!value)continue;
      const scale=value*1e-6,normalScale=value/8192;
      for(let j=0;j<data.length;j+=7){
        const i=3*(data[j]&65535);
        for(let k=0;k<3;k++){p[i+k]+=scale*data[j+1+k];n[i+k]+=normalScale*data[j+4+k];}
      }
    }
    for(const attribute of [position,normal]){
      attribute.clearUpdateRanges();
      for(const {start,end} of ranges)attribute.addUpdateRange(start,end-start);
      attribute.needsUpdate=true;
    }
  };
}
