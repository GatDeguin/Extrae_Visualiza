import {FACE_START, observedXY, sampleAspectRatio} from './h553-observations.js';

const unit=x=>Number.isFinite(x)?Math.max(0,Math.min(1,x)):0;

export function nativeSurfaceWeights(frame,hands,effectiveMotion) {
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
  if(effectiveMotion!=null){
    // The rig has already resolved missing observations and manual overrides.
    // An empty observed region stays neutral, even if old frame scores remain.
    for(const key of ['mouthPucker','mouthFunnel','mouthClose','mouthLeft','mouthRight','cheekPuff'])
      weights[key]=unit(effectiveMotion[key]);
    const sidedInner=['browInnerUpLeft','browInnerUpRight'].some(key=>Number.isFinite(effectiveMotion[key]));
    for(const side of ['Left','Right']){
      for(const key of ['browDown','browOuterUp','mouthPress','mouthUpperUp','mouthLowerDown','mouthStretch','mouthFrown','noseSneer'])
        weights[key+side]=unit(effectiveMotion[key+side]);
      weights['browInnerUp'+side]=unit(sidedInner?effectiveMotion['browInnerUp'+side]:effectiveMotion.browInnerUp);
      const open=1-unit(effectiveMotion['eyeBlink'+side]);
      weights['eyeWide'+side]=unit(effectiveMotion['eyeWide'+side])*open;
      weights['eyeSquint'+side]=unit(effectiveMotion['eyeSquint'+side])*open;
    }
    return weights;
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

function readTable(buffer){
  const size=new DataView(buffer).getUint32(0,true);
  const header=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,4,size)));
  const sections=header.version===1?[header]:header.version===2?header.meshes:null;
  if(!sections?.length)throw Error('Versión de detalle MANUS desconocida.');
  let offset=4+size;
  const meshes=sections.map(({mesh,vertices,channels})=>({mesh,vertices,channels:channels.map(([name,count])=>{
    const data=new Int16Array(buffer,offset,count*7);
    offset+=data.byteLength;
    return {name,data,value:0};
  })}));
  if(offset!==buffer.byteLength)throw Error('Tabla de detalle MANUS incompleta.');
  return {version:header.version,source:header.source,meshes};
}

// Offsets baked from the actual variant in micrometres; normal deltas use
// 1/8192 units. Every channel touching a vertex uses the same rest snapshot.
function bindSections(mesh,sections,faceSection) {
  if(!mesh)throw Error('Falta una malla del detalle anatómico MANUS.');
  const {position,normal}=mesh.geometry.attributes;
  if(sections.some(s=>s.mesh!==mesh.name||s.vertices!==position.count) ||
      normal.count!==position.count || position.isInterleavedBufferAttribute || normal.isInterleavedBufferAttribute)
    throw Error('El detalle anatómico no corresponde a la malla MANUS.');
  const used=new Set(),faceVertices=new Set();
  const channels=sections.flatMap(section=>section.channels);
  for(const {data} of channels){
    for(let j=0;j<data.length;j+=7){
      const slot=data[j]&65535;
      if(slot>=position.count)throw Error('Índice de piel fuera de la malla.');
      used.add(slot);
    }
  }
  for(const {data} of faceSection?.channels??[]){
    for(let j=0;j<data.length;j+=7)faceVertices.add(data[j]&65535);
  }
  const slots=Uint16Array.from([...used].sort((a,b)=>a-b));
  const rest=new Float32Array(slots.length*6),ranges=[],faceSlots=[];
  const p=position.array,n=normal.array;
  for(let j=0;j<slots.length;j++){
    const i=slots[j]*3;
    if(faceVertices.has(slots[j]))faceSlots.push(j);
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
    for(const j of faceSlots){
      const i=slots[j]*3,r=6*j+3;
      if(n[i]===rest[r]&&n[i+1]===rest[r+1]&&n[i+2]===rest[r+2])continue;
      const length=Math.hypot(n[i],n[i+1],n[i+2]);
      if(length>0){n[i]/=length;n[i+1]/=length;n[i+2]/=length;}
    }
    for(const attribute of [position,normal]){
      attribute.clearUpdateRanges();
      for(const {start,end} of ranges)attribute.addUpdateRange(start,end-start);
      attribute.needsUpdate=true;
    }
  };
}

export function bindNativeSurface(mesh,buffer){
  const apply=bindSections(mesh,readTable(buffer).meshes);
  if(mesh.name!=='Piel')return apply;
  return weights=>apply({...weights,
    pucker:weights.pucker??Math.max(unit(weights.mouthPucker),.75*unit(weights.mouthFunnel)),
    press:weights.press??(unit(weights.mouthPressLeft)+unit(weights.mouthPressRight))/2,
    cheek:weights.cheek??unit(weights.cheekPuff)});
}

export function bindCharacterSurface(meshes,bodyBuffer,faceBuffer){
  const body=readTable(bodyBuffer),face=readTable(faceBuffer);
  if(body.source!==face.source)throw Error('El mapa facial pertenece a otro cuerpo MANUS.');
  const names=new Set(face.meshes.map(section=>section.mesh));
  if(body.version!==1||face.version!==2||body.meshes[0].mesh!=='Piel'||face.meshes.length!==3||
      !['Piel','Cejas','Pestañas'].every(key=>names.has(key)))throw Error('Mapa facial MANUS incompleto.');
  const apply=face.meshes.map(section=>{
    const sections=[...body.meshes.filter(item=>item.mesh===section.mesh),section];
    return bindSections(meshes.find(mesh=>mesh.name===section.mesh),sections,section);
  });
  return weights=>{for(const update of apply)update(weights);};
}
